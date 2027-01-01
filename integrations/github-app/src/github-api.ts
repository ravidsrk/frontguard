/**
 * GitHub App authentication + API helpers (Task 7.2).
 *
 * - Mints a short-lived app JWT (RS256) from the app id + private key.
 * - Exchanges it for an installation access token.
 * - Creates/updates Check Runs.
 * - Detects/reads per-repo Frontguard config and opens config-bootstrap PRs
 *   (branch + commit + PR) for repos that don't have one yet.
 *
 * JWT signing uses Web Crypto (`RSASSA-PKCS1-v1_5` + SHA-256), so this runs on
 * both Workers and Node 18+.
 *
 * @module github-api
 */

import { isProduction, type CommitStatusEvent, type DeploymentStatusEvent } from './preview-url.js';

const DEFAULT_GITHUB_TIMEOUT_MS = 15_000;

/** base64url-encodes a string or bytes (no padding). */
export function base64url(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Encodes a DER length field (ASN.1 definite form). */
function derLength(length: number): Uint8Array {
  if (length < 0x80) return new Uint8Array([length]);
  const octets: number[] = [];
  let n = length;
  while (n > 0) {
    octets.unshift(n & 0xff);
    n >>>= 8;
  }
  return new Uint8Array([0x80 | octets.length, ...octets]);
}

/** Concatenates multiple Uint8Arrays. */
function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Wraps a PKCS#1 `RSAPrivateKey` DER blob inside a PKCS#8 `PrivateKeyInfo`
 * envelope so Web Crypto's `subtle.importKey('pkcs8', ...)` can import GitHub's
 * native `-----BEGIN RSA PRIVATE KEY-----` PEM files.
 */
export function wrapPkcs1InPkcs8(pkcs1Der: Uint8Array): Uint8Array {
  // INTEGER 0 (PKCS#8 version)
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  // SEQUENCE { OID 1.2.840.113549.1.1.1 (rsaEncryption), NULL }
  const rsaAlgId = new Uint8Array([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ]);
  // OCTET STRING <pkcs1Der>
  const privateKeyOctet = concatBytes(new Uint8Array([0x04]), derLength(pkcs1Der.length), pkcs1Der);
  const inner = concatBytes(version, rsaAlgId, privateKeyOctet);
  // SEQUENCE <inner>
  return concatBytes(new Uint8Array([0x30]), derLength(inner.length), inner);
}

/**
 * Encodes a repository path segment-by-segment for GitHub's Contents API so
 * nested paths like `.github/frontguard.yml` preserve `/` separators while
 * percent-encoding special characters inside each segment.
 */
export function encodeContentsPath(filePath: string): string {
  const segments = filePath.split('/').filter((seg) => seg.length > 0);
  if (segments.length === 0 || segments.some((seg) => seg === '.' || seg === '..')) {
    throw new Error(`Invalid repository file path: ${filePath}`);
  }
  return segments.map((seg) => encodeURIComponent(seg)).join('/');
}

/**
 * Imports a PKCS#8 (`BEGIN PRIVATE KEY`) or GitHub-native PKCS#1
 * (`BEGIN RSA PRIVATE KEY`) PEM private key for RS256 signing.
 */
export async function importPrivateKey(pem: string, subtle: SubtleCrypto = crypto.subtle): Promise<CryptoKey> {
  // A key kept in one line has the two characters \\n where it had line breaks.
  pem = pem.replace(/\\n/g, '\n');
  const isPkcs1 = /-----BEGIN RSA PRIVATE KEY-----/.test(pem);
  const isPkcs8 = /-----BEGIN PRIVATE KEY-----/.test(pem);
  if (!isPkcs1 && !isPkcs8) {
    throw new Error('Unsupported private key PEM format (expected PKCS#1 or PKCS#8)');
  }
  const body = pem
    .replace(/-----BEGIN (?:RSA )?PRIVATE KEY-----/g, '')
    .replace(/-----END (?:RSA )?PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const rawDer = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  const pkcs8Der = isPkcs1 ? wrapPkcs1InPkcs8(rawDer) : rawDer;
  return subtle.importKey(
    'pkcs8',
    pkcs8Der.buffer.slice(pkcs8Der.byteOffset, pkcs8Der.byteOffset + pkcs8Der.byteLength) as ArrayBuffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

/**
 * Mints a GitHub App JWT valid for ~10 minutes.
 *
 * @param appId - The GitHub App's numeric id.
 * @param privateKeyPem - The app's PEM private key.
 * @param now - Current time (injectable for tests).
 */
export async function createAppJwt(
  appId: string,
  privateKeyPem: string,
  now: Date = new Date(),
  subtle: SubtleCrypto = crypto.subtle,
): Promise<string> {
  const iat = Math.floor(now.getTime() / 1000) - 60;
  const exp = iat + 600;
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64url(JSON.stringify({ iat, exp, iss: appId }));
  const signingInput = `${header}.${payload}`;
  const key = await importPrivateKey(privateKeyPem, subtle);
  const sig = await subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${base64url(new Uint8Array(sig))}`;
}

/**
 * Exchanges an app JWT for an installation access token.
 */
export async function getInstallationToken(
  jwt: string,
  installationId: number,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const res = await fetchImpl(
    `https://api.github.com/app/installations/${encodeURIComponent(String(installationId))}/access_tokens`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'frontguard-github-app',
      },
      signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS),
    },
  );
  if (!res.ok) throw new Error(`Failed to get installation token: ${res.status}`);
  const data = (await res.json()) as { token: string };
  return data.token;
}

/** Standard headers for an authenticated installation request. */
function ghHeaders(token: string, json = false): Record<string, string> {
  const h: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'frontguard-github-app',
  };
  if (json) h['Content-Type'] = 'application/json';
  return h;
}

/**
 * Creates a Check Run on a commit via the Checks API.
 */
export async function createCheckRun(
  token: string,
  owner: string,
  repo: string,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: number }> {
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/check-runs`,
    {
      method: 'POST',
      headers: ghHeaders(token, true),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS),
    },
  );
  if (!res.ok) throw new Error(`Failed to create check run: ${res.status}`);
  return (await res.json()) as { id: number };
}

/** A Check Run as GitHub lists it (subset). */
export interface ListedCheck {
  id: number;
  status: string;
  conclusion?: string | null;
  external_id?: string | null;
  output?: { title?: string | null; summary?: string | null };
}

/** The Check Runs of this app that a commit has, also those that a newer one replaced. */
export async function listCheckRuns(
  token: string,
  owner: string,
  repo: string,
  { commitSha, name }: { commitSha: string; name: string },
  fetchImpl: typeof fetch = fetch,
): Promise<ListedCheck[]> {
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(commitSha)}/check-runs?check_name=${encodeURIComponent(name)}&filter=all&per_page=100`,
    { headers: ghHeaders(token), signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS) },
  );
  if (!res.ok) throw new Error(`Failed to list check runs: ${res.status}`);
  return ((await res.json()) as { check_runs: ListedCheck[] }).check_runs;
}

/** Reads one page of a list of a repository. */
async function getList<T>(token: string, owner: string, repo: string, path: string, fetchImpl: typeof fetch): Promise<T[]> {
  const res = await fetchImpl(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${path}`, {
    headers: ghHeaders(token),
    signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Failed to list ${path.split('?')[0]} of ${owner}/${repo}: ${res.status}`);
  const list = (await res.json()) as T[];
  if (!Array.isArray(list)) throw new Error(`GitHub sent no list for ${path.split('?')[0]} of ${owner}/${repo}`);
  return list;
}

/** Of a commit with more deployments, only the newest are looked at: each takes a request. */
const MAX_DEPLOYMENTS = 20;

/** Something that deployed a commit, as its webhook said it, and when (ISO string). */
type Reported<E> = E & { at: string };

/** The deployments of a commit that have succeeded. A newer deployment to the same environment makes one `inactive`, but it stays online. */
export async function listDeployments(
  token: string,
  owner: string,
  repo: string,
  sha: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Array<Reported<DeploymentStatusEvent>>> {
  const all = await getList<DeploymentStatusEvent['deployment'] & { id: number; created_at: string }>(
    token, owner, repo, `deployments?sha=${encodeURIComponent(sha)}&per_page=100`, fetchImpl,
  );
  const found = await Promise.all(
    all.filter((deployment) => !isProduction(deployment)).slice(0, MAX_DEPLOYMENTS).map(async (deployment) => {
      const statuses = await getList<DeploymentStatusEvent['deployment_status']>(token, owner, repo, `deployments/${deployment.id}/statuses?per_page=100`, fetchImpl);
      const last = statuses.find(({ state }) => state !== 'inactive');
      return last?.state === 'success' ? [{ deployment, deployment_status: last, at: deployment.created_at }] : [];
    }),
  );
  return found.flat();
}

/** The newest status of each context that a commit has. */
export async function listCommitStatuses(
  token: string,
  owner: string,
  repo: string,
  sha: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Array<Reported<CommitStatusEvent>>> {
  const newest = new Map<string, Reported<CommitStatusEvent>>();
  for (const status of await getList<CommitStatusEvent & { created_at: string }>(token, owner, repo, `commits/${encodeURIComponent(sha)}/statuses?per_page=100`, fetchImpl)) {
    if (!newest.has(status.context)) newest.set(status.context, { ...status, sha, at: status.created_at });
  }
  return [...newest.values()];
}

/** The branches below `folder`, with the newest commit of each. */
export async function listBranches(token: string, owner: string, repo: string, folder: string, fetchImpl: typeof fetch = fetch): Promise<Array<{ name: string; sha: string }>> {
  const found: Array<{ name: string; sha: string }> = [];
  for (let page = 1; ; page++) {
    const refs = await getList<{ ref: string; object: { sha: string } }>(
      token, owner, repo, `git/matching-refs/heads/${encodeContentsPath(folder)}/?per_page=100&page=${page}`, fetchImpl,
    );
    found.push(...refs.map(({ ref, object }) => ({ name: ref.replace(/^refs\/heads\//, ''), sha: object.sha })));
    if (refs.length < 100) return found;
  }
}

/** Whether a branch has a commit. */
export async function hasCommit(token: string, owner: string, repo: string, branch: string, sha: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const range = `${encodeURIComponent(sha)}...${encodeURIComponent(branch)}`;
  const res = await fetchImpl(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${range}?per_page=1`, {
    headers: ghHeaders(token),
    signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Failed to compare ${owner}/${repo} ${sha} with ${branch}: ${res.status}`);
  return ['ahead', 'identical'].includes(((await res.json()) as { status?: string }).status ?? '');
}

/**
 * Updates (completes) an existing Check Run via the Checks API.
 *
 * @param checkRunId - Id returned by {@link createCheckRun}.
 * @param payload - A Checks API payload, e.g. from `buildCheckRunPayload`.
 */
export async function updateCheckRun(
  token: string,
  owner: string,
  repo: string,
  checkRunId: number,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: number }> {
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/check-runs/${encodeURIComponent(String(checkRunId))}`,
    {
      method: 'PATCH',
      headers: ghHeaders(token, true),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS),
    },
  );
  if (!res.ok) throw new Error(`Failed to update check run: ${res.status}`);
  return (await res.json()) as { id: number };
}

/** Reads how far a Check Run is, and what it says. */
export async function getCheckRun(
  token: string,
  owner: string,
  repo: string,
  checkRunId: number,
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: string; output?: { title?: string | null; summary?: string | null } }> {
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/check-runs/${encodeURIComponent(String(checkRunId))}`,
    { headers: ghHeaders(token), signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS) },
  );
  if (!res.ok) throw new Error(`Failed to read check run: ${res.status}`);
  return (await res.json()) as { status: string; output?: { title?: string | null; summary?: string | null } };
}

/** A repository accessible to an installation. */
export interface InstallationRepo {
  name: string;
  owner: string;
  full_name: string;
  default_branch: string;
}

type RepoPayload = { name: string; owner: { login: string }; full_name: string; default_branch: string };

const toRepo = (r: RepoPayload): InstallationRepo => ({
  name: r.name,
  owner: r.owner.login,
  full_name: r.full_name,
  default_branch: r.default_branch,
});

/** Lists all repositories accessible to the current installation token. */
export async function getInstallationRepos(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<InstallationRepo[]> {
  const repos: InstallationRepo[] = [];
  for (let page = 1; ; page++) {
    const res = await fetchImpl(`https://api.github.com/installation/repositories?per_page=100&page=${page}`, {
      headers: ghHeaders(token),
      signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Failed to list installation repos: ${res.status}`);
    const { repositories } = (await res.json()) as { repositories: RepoPayload[] };
    repos.push(...repositories.map(toRepo));
    if (repositories.length < 100) return repos;
  }
}

/** Looks one repository up by its `owner/name`. */
export async function getRepo(
  token: string,
  fullName: string,
  fetchImpl: typeof fetch = fetch,
): Promise<InstallationRepo> {
  const res = await fetchImpl(`https://api.github.com/repos/${encodeContentsPath(fullName)}`, {
    headers: ghHeaders(token),
    signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Failed to read repository ${fullName}: ${res.status}`);
  return toRepo((await res.json()) as RepoPayload);
}

/**
 * The installation that a repository belongs to now, as the app itself sees it. GitHub leads on from the name it had before,
 * also to another owner. Undefined when the app is not installed there.
 */
export async function getRepoInstallation(jwt: string, owner: string, repo: string, fetchImpl: typeof fetch = fetch): Promise<number | undefined> {
  const res = await fetchImpl(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/installation`, {
    headers: ghHeaders(jwt),
    signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS),
  });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`Failed to read the installation of ${owner}/${repo}: ${res.status}`);
  return ((await res.json()) as { id: number }).id;
}

/** Contents of a file in a repo (decoded). */
export interface FileContents {
  path: string;
  sha: string;
  content: string;
}

class NotATextFile extends Error {}

/**
 * Fetches a file's contents via the Contents API.
 *
 * Returns `null` when the file does not exist (HTTP 404) — used for config
 * detection — and throws on other non-2xx responses, and when the answer has no
 * text: for a folder, a submodule, or a file over 1 MB.
 *
 * @param ref - Optional git ref (branch/tag/SHA).
 */
export async function getFileContents(
  token: string,
  owner: string,
  repo: string,
  path: string,
  ref?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FileContents | null> {
  const query = ref ? `?ref=${encodeURIComponent(ref)}` : '';
  const encodedPath = encodeContentsPath(path);
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}${query}`,
    {
      headers: ghHeaders(token),
      signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS),
    },
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Failed to get file contents (${path}): ${res.status}`);
  const data = (await res.json()) as { sha: string; content?: string; encoding?: string };
  if (data.encoding !== 'base64' || typeof data.content !== 'string') throw new NotATextFile(`\`${path}\` is not a file of up to 1 MB`);
  const content = new TextDecoder().decode(Uint8Array.from(atob(data.content.replace(/\n/g, '')), (c) => c.charCodeAt(0)));
  return { path, sha: data.sha, content };
}

/**
 * Resolves the head commit SHA of a branch via the git refs API.
 */
export async function getBranchSha(
  token: string,
  owner: string,
  repo: string,
  branch: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const encodedBranch = encodeContentsPath(branch);
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodedBranch}`,
    {
      headers: ghHeaders(token),
      signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS),
    },
  );
  if (!res.ok) throw new Error(`Failed to resolve branch ${branch}: ${res.status}`);
  const data = (await res.json()) as { object: { sha: string } };
  return data.object.sha;
}

/**
 * Creates a new branch (`refs/heads/<branch>`) pointing at `fromSha`.
 * Answers with false when it is there already.
 */
export async function createBranch(
  token: string,
  owner: string,
  repo: string,
  branch: string,
  fromSha: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`,
    {
      method: 'POST',
      headers: ghHeaders(token, true),
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: fromSha }),
      signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS),
    },
  );
  if (res.status === 422 && (await res.text()).includes('already exists')) return false;
  if (!res.ok) throw new Error(`Failed to create branch ${branch}: ${res.status}`);
  return true;
}

/**
 * Creates or updates a file on a branch via the Contents API.
 * Pass `sha` to update an existing file; omit it to create a new one.
 */
export async function createOrUpdateFile(
  token: string,
  owner: string,
  repo: string,
  path: string,
  content: string,
  message: string,
  branch: string,
  sha: string | undefined = undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  // Contents API expects standard base64 (with padding), not base64url.
  const bytes = new TextEncoder().encode(content);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  const encoded = btoa(bin);
  const body: Record<string, unknown> = { message, content: encoded, branch };
  if (sha) body.sha = sha;
  const encodedPath = encodeContentsPath(path);
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`,
    {
      method: 'PUT',
      headers: ghHeaders(token, true),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS),
    },
  );
  if (!res.ok) throw new Error(`Failed to write file ${path}: ${res.status}`);
}

/**
 * Opens a pull request.
 */
export async function createPullRequest(
  token: string,
  owner: string,
  repo: string,
  params: { title: string; head: string; base: string; body?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ number: number; html_url: string }> {
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`,
    {
      method: 'POST',
      headers: ghHeaders(token, true),
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS),
    },
  );
  if (!res.ok) throw new Error(`Failed to open PR on ${owner}/${repo}: ${res.status}`);
  return (await res.json()) as { number: number; html_url: string };
}

/** Whether a branch of the repo itself has, or had, a pull request. */
async function hasPullRequest(token: string, owner: string, repo: string, branch: string, fetchImpl: typeof fetch): Promise<boolean> {
  const query = new URLSearchParams({ head: `${owner}:${branch}`, state: 'all', per_page: '1' });
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?${query}`,
    { headers: ghHeaders(token), signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS) },
  );
  if (!res.ok) throw new Error(`Failed to list the PRs of ${owner}/${repo}: ${res.status}`);
  return ((await res.json()) as unknown[]).length > 0;
}

/** The open pull requests whose newest commit this is, from branches of the repo itself. */
export async function getOpenPullRequests(token: string, owner: string, repo: string, sha: string, fetchImpl: typeof fetch = fetch): Promise<number[]> {
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(sha)}/pulls?per_page=100`,
    { headers: ghHeaders(token), signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS) },
  );
  if (!res.ok) throw new Error(`Failed to list the PRs of ${owner}/${repo}@${sha}: ${res.status}`);
  const found = (await res.json()) as { number: number; state: string; head: { sha: string; repo?: { full_name?: string } | null } }[];
  const name = `${owner}/${repo}`.toLowerCase();
  return found
    .filter(({ state, head }) => state === 'open' && head.sha === sha && head.repo?.full_name?.toLowerCase() === name)
    .map(({ number }) => number);
}

/** Reads whether a pull request is open, and its newest commit and base branch. */
export async function getPullRequest(
  token: string,
  owner: string,
  repo: string,
  number: number,
  fetchImpl: typeof fetch = fetch,
): Promise<{ state: string; head: { sha: string }; base: { ref: string } }> {
  const res = await fetchImpl(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`, {
    headers: ghHeaders(token),
    signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Failed to read PR ${number} of ${owner}/${repo}: ${res.status}`);
  return (await res.json()) as { state: string; head: { sha: string }; base: { ref: string } };
}

/** A frontguard config discovered in a repo. */
export interface RepoConfig {
  path: string;
  /** `code` cannot be read without running it. */
  format: 'data' | 'code';
  content: string;
}

/** Candidate config locations, in priority order: first the ones the app can read. */
export const CONFIG_PATHS: ReadonlyArray<Pick<RepoConfig, 'path' | 'format'>> = [
  { path: '.github/frontguard.yml', format: 'data' },
  { path: '.github/frontguard.yaml', format: 'data' },
  { path: 'frontguard.config.json', format: 'data' },
  { path: 'frontguard.config.ts', format: 'code' },
  { path: 'frontguard.config.js', format: 'code' },
  { path: 'frontguard.config.mjs', format: 'code' },
  { path: 'frontguard.config.cjs', format: 'code' },
  { path: 'frontguard.config.mts', format: 'code' },
  { path: 'frontguard.config.cts', format: 'code' },
];

/** What the CLI reads from the `frontguard` key of a package.json, when there is no other config. */
async function settingsInPackage(getPackage: Promise<FileContents | null>): Promise<RepoConfig | null> {
  let text: string;
  try {
    text = (await getPackage)?.content.replace(/^\uFEFF/, '') ?? '{}';
  } catch (err) {
    // Every repository can have one that is not for us, so a link or a very large one says nothing.
    if (err instanceof NotATextFile) return null;
    throw err;
  }
  const path = 'package.json';
  try {
    const settings = (JSON.parse(text) as { frontguard?: unknown } | null)?.frontguard;
    return settings ? { path, format: 'data', content: JSON.stringify(settings) } : null;
  } catch {
    // Settings that nobody can read are not the same as none. A script of that name is a text.
    return /"frontguard"\s*:\s*\{/.test(text) ? { path, format: 'data', content: text } : null;
  }
}

/** Reads a repo's Frontguard configuration: the first one found, or `null`. */
export async function getRepoConfig(
  token: string,
  owner: string,
  repo: string,
  ref?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RepoConfig | null> {
  for (const candidate of CONFIG_PATHS) {
    const file = await getFileContents(token, owner, repo, candidate.path, ref, fetchImpl);
    if (file) return { path: candidate.path, format: candidate.format, content: file.content };
  }
  return settingsInPackage(getFileContents(token, owner, repo, 'package.json', ref, fetchImpl));
}

/**
 * The configuration in a commit of a pull request, when the pull request changes it. Undefined when it does not:
 * a branch can also have another file only because the base branch went on.
 */
export async function getChangedConfig(
  token: string,
  owner: string,
  repo: string,
  commits: { baseRef: string; head: string },
  onBase: RepoConfig | null,
  fetchImpl: typeof fetch = fetch,
): Promise<{ file: RepoConfig | null } | undefined> {
  const isSame = (a: RepoConfig | null, b: RepoConfig | null) => a?.path === b?.path && a?.content === b?.content;
  const file = await getRepoConfig(token, owner, repo, commits.head, fetchImpl);
  if (isSame(file, onBase)) return undefined;
  const range = `${encodeURIComponent(commits.baseRef)}...${encodeURIComponent(commits.head)}`;
  const res = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${range}?per_page=1`,
    { headers: ghHeaders(token), signal: AbortSignal.timeout(DEFAULT_GITHUB_TIMEOUT_MS) },
  );
  // Without a common start, the pull request brings what it has.
  if (res.status === 404) return { file };
  if (!res.ok) throw new Error(`Failed to compare ${owner}/${repo} ${commits.baseRef} with ${commits.head}: ${res.status}`);
  const start = ((await res.json()) as { merge_base_commit?: { sha?: string } }).merge_base_commit?.sha;
  return start && isSame(file, await getRepoConfig(token, owner, repo, start, fetchImpl)) ? undefined : { file };
}

/**
 * Default `frontguard.config.json` planted by the bootstrap PR. JSON, because
 * both the CLI and this app can read it.
 */
export const DEFAULT_CONFIG_JSON = `${JSON.stringify(
  {
    // Replaced at run time by the preview deployment.
    baseUrl: 'http://localhost:3000',
    routes: ['/'],
    viewports: [375, 768, 1440],
    threshold: 0.01,
  },
  null,
  2,
)}
`;

/**
 * Major version of the published GitHub Action that the bootstrap workflow
 * pins to. Using a tagged ref (e.g. `@v0`) instead of `@main` means new repos
 * don't break when the action's main branch changes (P1-11). The ref resolves
 * against the repo-root `action.yml` shim; OPS keeps the `v0` lightweight tag
 * moving forward on each minor release. Bump this when we cut a `v1` of the
 * action.
 */
export const ACTION_REF = 'ravidsrk/frontguard@v0';

/**
 * Default `.github/workflows/frontguard.yml` planted alongside the config.
 *
 * Pins to the tagged action ref rather than `@main` so a green install today
 * stays green next week. Somebody has to add the address to test, or a step
 * that starts the app; users can still drive runs through the
 * hosted GitHub App + Cloud API path, in which case this file is harmless and
 * can be deleted.
 */
export const DEFAULT_WORKFLOW_YML = `# Frontguard visual regression workflow.
# Pinned to a tagged release of the action so this file keeps working as the
# action evolves. Bump to a new major (e.g. \`@v1\`) when prompted.
name: Frontguard
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
# It reads baselines and comments on pull requests. It never updates baselines.
permissions:
  contents: read
  pull-requests: write
concurrency:
  group: frontguard-\${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: true
jobs:
  visual-regression:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v7
        with:
          # The history says which baselines belong to this branch, and what it changed.
          fetch-depth: 0
      - name: Fetch Frontguard baselines
        run: |
          set -euo pipefail
          set +e
          git ls-remote --exit-code --heads origin frontguard-baselines >/dev/null 2>&1
          status=$?
          set -e
          if [ "$status" -eq 0 ]; then
            git fetch --no-tags origin +refs/heads/frontguard-baselines:refs/remotes/origin/frontguard-baselines
          elif [ "$status" -eq 2 ]; then
            echo "origin/frontguard-baselines is not published. Comparison will fail closed until it is."
          else
            echo "Could not check origin/frontguard-baselines (git ls-remote exited $status)." >&2
            exit "$status"
          fi
      - name: Frontguard
        uses: ${ACTION_REF}
        with:
          # The address to test. Set \`url\` to the preview of the pull request, or start your
          # app in a step before this one. Without \`url\` it is \`baseUrl\` of the config.
          # The action comments on the pull request and uploads the report.
          config: ./frontguard.config.json
`;

/**
 * Bootstraps a default `frontguard.config.json` (and matching workflow) via a
 * pull request when the repo has no Frontguard config yet.
 *
 * Returns the opened PR, or `null` when a config already exists, or a PR for it does or did (skipped).
 */
export async function bootstrapConfigPr(
  token: string,
  repo: { owner: string; name: string; default_branch: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ number: number; html_url: string } | null> {
  // Skip if any known config already exists on the default branch.
  const existing = await getRepoConfig(token, repo.owner, repo.name, repo.default_branch, fetchImpl);
  if (existing) return null;

  const branch = 'frontguard/bootstrap-config';
  // A pull request that somebody closed is not opened again, also when its branch was deleted.
  if (await hasPullRequest(token, repo.owner, repo.name, branch, fetchImpl)) return null;
  const baseSha = await getBranchSha(token, repo.owner, repo.name, repo.default_branch, fetchImpl);
  const created = await createBranch(token, repo.owner, repo.name, branch, baseSha, fetchImpl);
  // The branch of an attempt that failed is used again.
  const addFile = async (path: string, content: string, message: string): Promise<void> => {
    if (!created && (await getFileContents(token, repo.owner, repo.name, path, branch, fetchImpl))) return;
    await createOrUpdateFile(token, repo.owner, repo.name, path, content, message, branch, undefined, fetchImpl);
  };
  await addFile('frontguard.config.json', DEFAULT_CONFIG_JSON, 'chore: add Frontguard config');
  // The workflow file is best-effort: if a repo already pins a different
  // CI tool or restricts workflow writes, we still want the config PR to
  // succeed. Per-file failures are swallowed.
  try {
    await addFile('.github/workflows/frontguard.yml', DEFAULT_WORKFLOW_YML, 'chore: add Frontguard workflow');
  } catch (err) {
    console.warn(
      `[github-app] Could not plant workflow file in ${repo.owner}/${repo.name}: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }
  return createPullRequest(
    token,
    repo.owner,
    repo.name,
    {
      title: 'Add Frontguard config',
      head: branch,
      base: repo.default_branch,
      body:
        'This PR adds a default `frontguard.config.json` and a matching workflow so ' +
        'Frontguard can run visual regression checks on your pull requests.\n\n' +
        'The workflow pins to a tagged release of the action ' +
        `(\`${ACTION_REF}\`) so it stays stable as the action evolves.\n\n` +
        'For the checks of the GitHub App, `baseUrl` is replaced by the preview deployment of each pull request. ' +
        'The workflow needs a `url`, or a step that starts your app, before it can take pictures. ' +
        'Tweak the `routes`, `viewports`, and `threshold` to fit your app, then merge. ✅',
    },
    fetchImpl,
  );
}
