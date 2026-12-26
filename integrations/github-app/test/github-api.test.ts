import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { readRepoConfig } from '../src/repo-config.js';
import {
  base64url,
  createAppJwt,
  getInstallationToken,
  createCheckRun,
  updateCheckRun,
  getInstallationRepos,
  getFileContents,
  getBranchSha,
  createBranch,
  createOrUpdateFile,
  createPullRequest,
  CONFIG_PATHS,
  getRepoConfig,
  bootstrapConfigPr,
  DEFAULT_CONFIG_JSON,
} from '../src/github-api.js';

/** Builds a fetch mock from an ordered list of route handlers. */
type Route = { match: (url: string, init?: RequestInit) => boolean; respond: (url: string, init?: RequestInit) => Response };
function mockFetch(routes: Route[], calls: Array<{ url: string; init?: RequestInit }> = []) {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const route = routes.find((r) => r.match(url, init));
    if (!route) throw new Error(`Unmatched fetch: ${(init?.method ?? 'GET')} ${url}`);
    return route.respond(url, init);
  }) as unknown as typeof fetch;
}

describe('base64url', () => {
  it('encodes without padding and url-safe', () => {
    expect(base64url('hello')).toBe('aGVsbG8');
    expect(base64url('>>>')).not.toContain('+');
    expect(base64url('???')).not.toContain('/');
  });
});

describe('createAppJwt', () => {
  it('mints a verifiable RS256 JWT', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

    const now = new Date('2026-01-01T00:00:00Z');
    const jwt = await createAppJwt('12345', pem, now);
    const [header, payload, sig] = jwt.split('.');
    expect(header && payload && sig).toBeTruthy();

    // Decode payload claims.
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    expect(claims.iss).toBe('12345');
    expect(claims.exp - claims.iat).toBe(600);

    // Verify the RS256 signature with the public key.
    const verifier = createVerify('RSA-SHA256');
    verifier.update(`${header}.${payload}`);
    verifier.end();
    const sigBytes = Buffer.from(sig, 'base64url');
    expect(verifier.verify(publicKey, sigBytes)).toBe(true);
  });

  it('mints a verifiable RS256 JWT from GitHub PKCS#1 RSA PRIVATE KEY PEM', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pkcs1Pem = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;
    expect(pkcs1Pem).toContain('BEGIN RSA PRIVATE KEY');

    const now = new Date('2026-01-01T00:00:00Z');
    const jwt = await createAppJwt('98765', pkcs1Pem, now);
    const [header, payload, sig] = jwt.split('.');
    expect(header && payload && sig).toBeTruthy();

    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    expect(claims.iss).toBe('98765');

    const verifier = createVerify('RSA-SHA256');
    verifier.update(`${header}.${payload}`);
    verifier.end();
    expect(verifier.verify(publicKey, Buffer.from(sig, 'base64url'))).toBe(true);
  });
});

describe('getInstallationToken', () => {
  it('exchanges a JWT for an installation token', async () => {
    let captured: { url: string; auth: string } | null = null;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      captured = { url, auth: (init.headers as Record<string, string>).Authorization };
      return new Response(JSON.stringify({ token: 'ghs_abc' }), { status: 201 });
    }) as unknown as typeof fetch;
    const token = await getInstallationToken('jwt123', 99, fakeFetch);
    expect(token).toBe('ghs_abc');
    expect(captured!.url).toContain('/app/installations/99/access_tokens');
    expect(captured!.auth).toBe('Bearer jwt123');
  });

  it('throws on failure', async () => {
    const fakeFetch = (async () => new Response('no', { status: 403 })) as unknown as typeof fetch;
    await expect(getInstallationToken('j', 1, fakeFetch)).rejects.toThrow(/403/);
  });
});

describe('createCheckRun', () => {
  it('POSTs the check-run payload', async () => {
    let captured: { url: string; body: unknown } | null = null;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      captured = { url, body: JSON.parse(init.body as string) };
      return new Response(JSON.stringify({ id: 555 }), { status: 201 });
    }) as unknown as typeof fetch;
    const res = await createCheckRun('tok', 'acme', 'web', { name: 'X', head_sha: 'abc', status: 'in_progress' }, fakeFetch);
    expect(res.id).toBe(555);
    expect(captured!.url).toContain('/repos/acme/web/check-runs');
  });
});

describe('updateCheckRun', () => {
  it('PATCHes the check-run with a completed payload', async () => {
    let captured: { url: string; method?: string; body: Record<string, unknown> } | null = null;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      captured = { url, method: init.method, body: JSON.parse(init.body as string) };
      return new Response(JSON.stringify({ id: 555 }), { status: 200 });
    }) as unknown as typeof fetch;
    const res = await updateCheckRun(
      'tok',
      'acme',
      'web',
      555,
      { status: 'completed', conclusion: 'success' },
      fakeFetch,
    );
    expect(res.id).toBe(555);
    expect(captured!.url).toContain('/repos/acme/web/check-runs/555');
    expect(captured!.method).toBe('PATCH');
    expect(captured!.body.conclusion).toBe('success');
  });

  it('throws on failure', async () => {
    const fakeFetch = (async () => new Response('no', { status: 422 })) as unknown as typeof fetch;
    await expect(
      updateCheckRun('t', 'o', 'r', 1, { status: 'completed' }, fakeFetch),
    ).rejects.toThrow(/422/);
  });
});

describe('getInstallationRepos', () => {
  it('maps the repositories payload', async () => {
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          repositories: [
            { name: 'web', owner: { login: 'acme' }, full_name: 'acme/web', default_branch: 'main' },
            { name: 'api', owner: { login: 'acme' }, full_name: 'acme/api', default_branch: 'trunk' },
          ],
        }),
        { status: 200 },
      )) as unknown as typeof fetch;
    const repos = await getInstallationRepos('tok', fakeFetch);
    expect(repos).toHaveLength(2);
    expect(repos[0]).toEqual({ name: 'web', owner: 'acme', full_name: 'acme/web', default_branch: 'main' });
    expect(repos[1].default_branch).toBe('trunk');
  });
});

describe('getFileContents', () => {
  it('returns null on 404 (missing file)', async () => {
    const fakeFetch = (async () => new Response('not found', { status: 404 })) as unknown as typeof fetch;
    const res = await getFileContents('tok', 'acme', 'web', 'frontguard.config.ts', undefined, fakeFetch);
    expect(res).toBeNull();
  });

  it('decodes base64 content when present', async () => {
    const original = 'export default {};\n';
    const b64 = Buffer.from(original).toString('base64');
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ sha: 'abc123', content: b64, encoding: 'base64' }), {
        status: 200,
      })) as unknown as typeof fetch;
    const res = await getFileContents('tok', 'acme', 'web', 'frontguard.config.ts', 'feature', fakeFetch);
    expect(res).not.toBeNull();
    expect(res!.sha).toBe('abc123');
    expect(res!.content).toBe(original);
  });

  it('encodes nested Contents API paths segment-by-segment (preserves / in .github/frontguard.yml)', async () => {
    let requestedUrl = '';
    const fakeFetch = (async (url: string) => {
      requestedUrl = url;
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;
    await getFileContents('tok', 'acme', 'web', '.github/frontguard.yml', 'main', fakeFetch);
    expect(requestedUrl).toBe(
      'https://api.github.com/repos/acme/web/contents/.github/frontguard.yml?ref=main',
    );
    expect(requestedUrl).not.toContain('%2F');
  });
});

describe('getBranchSha / createBranch / createOrUpdateFile / createPullRequest', () => {
  it('resolves a branch head sha', async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ object: { sha: 'base-sha' } }), { status: 200 })) as unknown as typeof fetch;
    expect(await getBranchSha('t', 'acme', 'web', 'main', fakeFetch)).toBe('base-sha');
  });

  it('creates a branch ref', async () => {
    let body: Record<string, unknown> | null = null;
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      return new Response('{}', { status: 201 });
    }) as unknown as typeof fetch;
    await createBranch('t', 'acme', 'web', 'frontguard/bootstrap-config', 'base-sha', fakeFetch);
    expect(body!.ref).toBe('refs/heads/frontguard/bootstrap-config');
    expect(body!.sha).toBe('base-sha');
  });

  it('PUTs base64 content for a new file', async () => {
    let body: Record<string, unknown> | null = null;
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      return new Response('{}', { status: 201 });
    }) as unknown as typeof fetch;
    await createOrUpdateFile('t', 'acme', 'web', 'frontguard.config.ts', 'hi 🚀', 'msg', 'branch', undefined, fakeFetch);
    expect(Buffer.from(body!.content as string, 'base64').toString()).toBe('hi 🚀');
    expect(body!.sha).toBeUndefined();
  });

  it('opens a PR and returns its url', async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ number: 12, html_url: 'https://github.com/acme/web/pull/12' }), {
        status: 201,
      })) as unknown as typeof fetch;
    const pr = await createPullRequest('t', 'acme', 'web', { title: 'T', head: 'b', base: 'main' }, fakeFetch);
    expect(pr.number).toBe(12);
    expect(pr.html_url).toContain('/pull/12');
  });
});

describe('getRepoConfig', () => {
  it('returns the ts config when present', async () => {
    const b64 = Buffer.from('export default {}\n').toString('base64');
    const fakeFetch = (async (url: string) => {
      if (url.includes('frontguard.config.ts'))
        return new Response(JSON.stringify({ sha: 's', content: b64, encoding: 'base64' }), { status: 200 });
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;
    const cfg = await getRepoConfig('t', 'acme', 'web', 'main', fakeFetch);
    expect(cfg).not.toBeNull();
    expect(cfg!.format).toBe('code');
    expect(cfg!.path).toBe('frontguard.config.ts');
  });

  it('prefers .github/frontguard.yml, which the app can read', async () => {
    const b64 = Buffer.from('threshold: 0.02\n').toString('base64');
    const fakeFetch = (async (url: string) => {
      if (url.includes('frontguard.config.ts') || url.includes('frontguard.yml'))
        return new Response(JSON.stringify({ sha: 's', content: b64, encoding: 'base64' }), { status: 200 });
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;
    const cfg = await getRepoConfig('t', 'acme', 'web', undefined, fakeFetch);
    expect(cfg!.format).toBe('data');
    expect(cfg!.content).toContain('threshold');
  });

  // R-1052
  it('knows every config that the command line finds by itself', async () => {
    const { CONFIG_FILES } = await import('../../../packages/cli/src/core/config.js');
    const paths = CONFIG_PATHS.map(({ path }) => path);
    expect(CONFIG_FILES.filter((name) => !paths.includes(name))).toEqual([]);

    const inPackage = (text: string) =>
      getRepoConfig('t', 'acme', 'web', 'main', (async (url: string) =>
        url.includes('package.json')
          ? new Response(JSON.stringify({ sha: 's', content: Buffer.from(text).toString('base64'), encoding: 'base64' }), { status: 200 })
          : new Response('nope', { status: 404 })) as unknown as typeof fetch);
    expect(await inPackage('{"name":"web","frontguard":{"threshold":0.02}}')).toEqual({ path: 'package.json', format: 'data', content: '{"threshold":0.02}' });
    expect(await inPackage('{"name":"web"}')).toBeNull();
    expect(await inPackage('{"name":')).toBeNull();
    // R-1083
    expect(await inPackage('{"scripts":{"frontguard":"frontguard run"},}')).toBeNull();

    // R-1063: settings that cannot be read are not the same as none, also where YAML would read the file.
    for (const broken of ['{"frontguard":{"routes":["/"]},}', '{"frontguard":{\n<<<<<<< HEAD\n"threshold":0.02}}']) {
      const file = await inPackage(broken);
      expect(file).toMatchObject({ path: 'package.json' });
      expect(() => readRepoConfig(file)).toThrow('`package.json` could not be parsed');
    }
    // R-1064: a link or a file over 1 MB is no reason to stop, but an outage is.
    const answer = (status: number, body: unknown) =>
      getRepoConfig('t', 'acme', 'web', 'main', (async (url: string) =>
        url.includes('package.json') ? new Response(JSON.stringify(body), { status }) : new Response('nope', { status: 404 })) as unknown as typeof fetch);
    expect(await answer(200, { sha: 's', content: '', encoding: 'none' })).toBeNull();
    expect(await answer(200, [])).toBeNull();
    await expect(answer(503, {})).rejects.toThrow('503');
  });

  it('returns null when no config exists', async () => {
    const fakeFetch = (async () => new Response('nope', { status: 404 })) as unknown as typeof fetch;
    expect(await getRepoConfig('t', 'acme', 'web', undefined, fakeFetch)).toBeNull();
  });
});

describe('bootstrapConfigPr', () => {
  const repo = { owner: 'acme', name: 'web', default_branch: 'main' };

  it('skips when a config already exists', async () => {
    const b64 = Buffer.from('export default {}\n').toString('base64');
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = mockFetch(
      [
        {
          match: (u) => u.includes('contents/frontguard.config.ts'),
          respond: () => new Response(JSON.stringify({ sha: 's', content: b64, encoding: 'base64' }), { status: 200 }),
        },
        { match: (u) => u.includes('/contents/'), respond: () => new Response('no', { status: 404 }) },
      ],
      calls,
    );
    const pr = await bootstrapConfigPr('tok', repo, fetchImpl);
    expect(pr).toBeNull();
    // Only the config-detection call should have happened (no branch/PR writes).
    expect(calls.some((c) => c.url.includes('/git/refs'))).toBe(false);
    expect(calls.some((c) => c.url.includes('/pulls'))).toBe(false);
  });

  it('opens a bootstrap PR with the default config when missing', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    let writtenConfig = '';
    let writtenWorkflow = '';
    const fetchImpl = mockFetch(
      [
        // config detection → not found (both candidates)
        { match: (u, i) => u.includes('/contents/') && (i?.method ?? 'GET') === 'GET', respond: () => new Response('no', { status: 404 }) },
        // resolve base branch sha
        { match: (u) => u.includes('/git/ref/heads/main'), respond: () => new Response(JSON.stringify({ object: { sha: 'base' } }), { status: 200 }) },
        // create branch
        { match: (u, i) => u.includes('/git/refs') && i?.method === 'POST', respond: () => new Response('{}', { status: 201 }) },
        // write config file
        {
          match: (u, i) => u.includes('/contents/frontguard.config.json') && i?.method === 'PUT',
          respond: (_u, i) => {
            const body = JSON.parse((i!.body as string) ?? '{}');
            writtenConfig = Buffer.from(body.content, 'base64').toString();
            return new Response('{}', { status: 201 });
          },
        },
        // write workflow file
        {
          match: (u, i) => u.includes('/contents/') && u.includes('frontguard.yml') && i?.method === 'PUT',
          respond: (_u, i) => {
            const body = JSON.parse((i!.body as string) ?? '{}');
            writtenWorkflow = Buffer.from(body.content, 'base64').toString();
            return new Response('{}', { status: 201 });
          },
        },
        { match: (u, i) => u.includes('/pulls?') && (i?.method ?? 'GET') === 'GET', respond: () => new Response('[]') },
        // open PR
        { match: (u, i) => u.includes('/pulls') && i?.method === 'POST', respond: () => new Response(JSON.stringify({ number: 1, html_url: 'https://github.com/acme/web/pull/1' }), { status: 201 }) },
      ],
      calls,
    );
    const pr = await bootstrapConfigPr('tok', repo, fetchImpl);
    expect(pr).not.toBeNull();
    expect(pr!.number).toBe(1);
    expect(writtenConfig).toBe(DEFAULT_CONFIG_JSON);
    // The workflow file pins to the tagged action ref (P1-11), not @main.
    expect(writtenWorkflow).toContain('ravidsrk/frontguard@v0');
    expect(writtenWorkflow).not.toContain('@main');
    expect(calls.some((c) => c.url.includes('/pulls'))).toBe(true);
  });

  it('does not open a PR again that somebody closed, also when its branch was deleted', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = mockFetch(
      [
        { match: (u) => u.includes('/pulls?') && u.includes('state=all'), respond: () => new Response('[{"number":1}]') },
        { match: (u, i) => u.includes('/contents/') && (i?.method ?? 'GET') === 'GET', respond: () => new Response('no', { status: 404 }) },
        { match: (u) => u.includes('/git/ref/heads/main'), respond: () => new Response('{"object":{"sha":"base"}}') },
        { match: () => true, respond: () => new Response('{"number":2,"html_url":"x"}', { status: 201 }) },
      ],
      calls,
    );
    expect(await bootstrapConfigPr('tok', repo, fetchImpl)).toBeNull();
    expect(calls.filter(({ init }) => (init?.method ?? 'GET') !== 'GET')).toEqual([]);
  });

  describe('when the branch is left from an attempt that failed', () => {
    const CONFIG = 'frontguard.config.json';
    const WORKFLOW = '.github/workflows/frontguard.yml';
    /** GitHub with a repository whose branch has these files, and these pull requests for it. */
    function github(onBranch: string[], pulls: string[], message = 'Reference already exists') {
      const done: string[] = [];
      const fetchImpl = (async (input: string, init?: RequestInit) => {
        const url = new URL(input);
        const method = init?.method ?? 'GET';
        const file = /\/contents\/(.+)$/.exec(url.pathname)?.[1];
        const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
        if (file && method === 'GET') {
          const there = url.searchParams.get('ref') === 'frontguard/bootstrap-config' && onBranch.includes(file);
          return there ? answer({ sha: 's', content: 'e30=', encoding: 'base64' }) : answer({}, 404);
        }
        if (url.pathname.includes('/git/ref/')) return answer({ object: { sha: 'base' } });
        if (url.pathname.endsWith('/git/refs')) return answer({ message }, 422);
        if (url.pathname.endsWith('/pulls') && method === 'GET') {
          expect(url.searchParams.get('head')).toBe('acme:frontguard/bootstrap-config');
          return answer(url.searchParams.get('state') === 'all' ? pulls.map((state) => ({ number: 1, state })) : []);
        }
        done.push(file ?? url.pathname.split('/').at(-1)!);
        // GitHub refuses to replace a file without its sha.
        if (file && onBranch.includes(file)) return answer({ message: 'sha was not supplied' }, 422);
        return answer({ number: 2, html_url: 'x' }, 201);
      }) as unknown as typeof fetch;
      return { done, fetchImpl };
    }

    it.each([
      [[], [CONFIG, WORKFLOW, 'pulls']],
      [[CONFIG], [WORKFLOW, 'pulls']],
      [[CONFIG, WORKFLOW], ['pulls']],
    ])('goes on where it stopped, with %j there', async (onBranch, expected) => {
      const { done, fetchImpl } = github(onBranch, []);
      expect(await bootstrapConfigPr('tok', repo, fetchImpl)).toMatchObject({ number: 2 });
      expect(done).toEqual(expected);
    });

    it.each(['open', 'closed'])('leaves a pull request that is %s alone', async (state) => {
      const { done, fetchImpl } = github([CONFIG], [state]);
      expect(await bootstrapConfigPr('tok', repo, fetchImpl)).toBeNull();
      expect(done).toEqual([]);
    });

    it('still fails when the branch cannot be created for another reason', async () => {
      const { done, fetchImpl } = github([], [], 'Object does not exist');
      await expect(bootstrapConfigPr('tok', repo, fetchImpl)).rejects.toThrow('422');
      expect(done).toEqual([]);
    });
  });
});
