/**
 * Which commit a baseline was first saved from, and whether this branch has that work.
 *
 * All branches share one set of baselines. A page that is new on a branch has its baseline there before
 * any other branch has the page, so there a 404 is no news.
 *
 * @module storage/saved-from
 */

import { execFileSync } from 'node:child_process';
import { relative, resolve } from 'node:path';
import type { BaselineManifest, FrontguardConfig, SavedFrom } from '../core/types.js';
import { excludeSetting } from '../discovery/left-out.js';
import { loadSibling } from '../cli/load-sibling.js';
import { GIT_TIMEOUT, gitEnv } from '../utils/git.js';
import { isLocalHost } from '../utils/local-https.js';
import { withoutSecretParams } from '../utils/redact.js';
import { CLI_COMMAND } from '../utils/text.js';
import type * as AddedPage from './added-page.js';
import type { FilesByCommit } from './added-page.js';
import { isOwnFile } from './own-files.js';

/** What git prints, or nothing when it fails. */
export function gitIn(cwd: string): (...args: string[]) => string | undefined {
  return (...args) => {
    try {
      return execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        env: gitEnv(),
        maxBuffer: 64 * 1024 * 1024,
        timeout: GIT_TIMEOUT,
      }).trim();
    } catch {
      return undefined;
    }
  };
}

/** The remote that this project shares its baselines on. Nothing when there is no remote. */
export function baselineRemote(git: (...args: string[]) => string | undefined, branch = 'frontguard-baselines'): string | undefined {
  const names = lines(git('remote'));
  if (names.includes('origin')) return 'origin';
  if (names.length < 2) return names[0];
  const followedBy = (of = ''): string | undefined => names.find((name) => name === git('config', '--get', `branch.${of}.remote`));
  const known = followedBy(branch);
  if (known) return known;
  // The current branch comes last: it can follow a fork, and the answer must not change with the branch.
  const usual = followedBy('main') ?? followedBy('master') ?? followedBy(git('branch', '--show-current')) ?? names[0];
  const tip = (name: string): string => `refs/remotes/${name}/${branch}`;
  // A remote with baselines that shares no commit is another project.
  const root = lines(git('rev-list', '--max-parents=0', 'HEAD'))[0];
  const holders = names.filter((name) =>
    git('rev-parse', '--verify', '--quiet', tip(name)) && root && git('for-each-ref', '--count=1', `--contains=${root}`, `refs/remotes/${name}`));
  // A fork can have an old copy of them.
  const newest = holders.filter((name) => holders.every((other) => git('merge-base', '--is-ancestor', tip(other), tip(name)) !== undefined));
  const best = newest.length > 0 ? newest : holders;
  return best.length === 0 || best.includes(usual!) ? usual : best[0];
}

const isCommit = (id: string | undefined): id is string => /^[0-9a-f]{40,64}$/.test(id ?? '');
/** The branches among these refs. `origin/HEAD` is another name for one, and a pull request is not one. */
const branchesIn = (refs = ''): string[] => refs.split('\n').filter((ref) => ref && !/\/HEAD$|^refs\/remotes\/pull\//.test(ref));
const shortName = (ref: string): string => ref.replace(/^refs\/(?:heads|remotes\/[^/]+)\//, '');

/** GitHub tests a pull request on a merge that no branch ever gets. */
const isPullMerge = (): boolean => /^refs\/pull\/\d+\/merge$/.test(process.env.GITHUB_REF ?? '');

/** The work of the pull request: the second parent of that merge. */
function pullHead(git: ReturnType<typeof gitIn>): string | undefined {
  if (!isPullMerge()) return undefined;
  // A shallow clone does not have the parent, but the commit still names it.
  const parents = [...(git('cat-file', '-p', 'HEAD') ?? '').split('\n\n', 1)[0]!.matchAll(/^parent (\w+)$/gm)];
  return isCommit(parents[1]?.[1]) ? parents[1][1] : undefined;
}

/** Whether there is work that is not committed yet. A report that `.gitignore` does not name is no such work. */
function hasOwnWork(git: ReturnType<typeof gitIn>): boolean {
  const status = git('status', '--porcelain');
  if (!status) return status === undefined;
  if (lines(status).some((line) => !line.startsWith('?? '))) return true;
  const top = git('rev-parse', '--show-toplevel');
  const files = git('ls-files', '-z', '--others', '--exclude-standard', '--full-name', ':/');
  return !top || !files || files.split('\0').some((file) => file !== '' && !isOwnFile(top, file));
}

/** The commit to write next to a new baseline. Nothing outside of a repository, or before its first commit. */
export function currentSource(cwd = process.cwd()): SavedFrom | undefined {
  const git = gitIn(cwd);
  let commit = git('rev-parse', '--verify', '--quiet', 'HEAD^{commit}');
  if (!isCommit(commit)) return undefined;
  const { GITHUB_REF = '', GITHUB_REF_NAME, GITHUB_HEAD_REF } = process.env;
  const isPull = isPullMerge();
  commit = pullHead(git) ?? commit;
  const branch = git('symbolic-ref', '--short', '--quiet', 'HEAD') || (isPull ? GITHUB_HEAD_REF : GITHUB_REF && GITHUB_REF_NAME);
  return { commit, ...(branch ? { branch } : {}), ...(hasOwnWork(git) ? { uncommitted: true as const } : {}) };
}

/**
 * `here`: this branch has the work. `elsewhere`: only the other branch has it. `unknown`: this clone cannot tell,
 * and with `branch`, some of that branch can be here under other commits.
 */
export type Origin = { at: 'here' } | { at: 'elsewhere'; branch: string; tips: string[] } | { at: 'unknown'; from?: SavedFrom; branch?: string };

/** What is known about a page that is gone: it was never here, or what to say in the error. */
export type Gone = { leftOut: string } | { note: string };

/** Text for a shell. */
const quoted = (text: string): string => (/^[\w:/.@%-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`);

type Told = Partial<Pick<FrontguardConfig, 'baseUrl' | 'discover' | 'noConfigFile' | 'explicitBaseUrl' | 'configDir' | 'configFile'>>;

/** Says how to remove the baselines of a page which is gone for good, with the same config and address as this command. */
export function pruneAdvice({ baseUrl = '', noConfigFile, explicitBaseUrl, configDir, configFile }: Told = {}, needsConfirm = false): string {
  const address = noConfigFile || explicitBaseUrl ? withoutSecretParams(baseUrl) : '';
  const url = (configDir && configFile ? ` --config ${quoted(relative(process.cwd(), resolve(configDir, configFile)))}` : '') + (address && ` --url ${quoted(address)}`);
  const secret = address && address !== baseUrl ? ' (put the secret back into the address, it is left out here)' : '';
  return `run \`${CLI_COMMAND} prune-baselines --apply${needsConfirm ? ' --confirm-gone' : ''}${url}\`${secret}`;
}

/**
 * An app at another address, such as a preview, was built from the branch and not from the merge that GitHub checks out.
 * A name without a dot, such as `web` in Docker Compose, and a private address belong to a server that this job started.
 */
function isBuiltElsewhere(baseUrl: string | undefined): boolean {
  if (baseUrl === undefined || !URL.canParse(baseUrl)) return false;
  const { hostname } = new URL(baseUrl);
  const isNear = /^[^.:]+$|^host\.docker\.internal$|^(?:127|10|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))\.[\d.]+$|^\[(?:f[cd]|fe[89ab])[\da-f]*:/.test(hostname);
  return !isNear && !isLocalHost(hostname);
}

export const lines = (text = ''): string[] => text.split('\n').filter(Boolean);

/** Every file that a commit after `base` changed, also when a later one took it back. */
export function touched(git: ReturnType<typeof gitIn>, base: string, tip: string): string[] | undefined {
  const files = git('log', '-m', '--format=', '--name-only', '--no-renames', '-z', `${base}..${tip}`, '--');
  return files?.split(/[\0\n]/).filter(Boolean);
}

export class Origins {
  private readonly git: ReturnType<typeof gitIn>;
  private readonly seen = new Map<string, Origin>();
  private readonly branchFiles: FilesByCommit = new Map();

  /** The commit that the app was built from. */
  private readonly tip: string;
  /** The branch without what the merge of a pull request adds, when the app does not have that. */
  private readonly merged?: Origins;

  constructor(private readonly cwd = process.cwd(), private readonly config: Told = {}, tip?: string) {
    this.git = gitIn(cwd);
    const head = isBuiltElsewhere(config.baseUrl) ? pullHead(this.git) : undefined;
    this.tip = tip ?? head ?? 'HEAD';
    if (head) this.merged = new Origins(cwd, {}, 'HEAD');
  }

  /** The setting that leaves out this page and no other. */
  private exclude(manifest: BaselineManifest | null, page: string): string {
    return excludeSetting(page, Object.keys(manifest?.routes ?? {}), { baseUrl: '', ...this.config });
  }

  /** The branch that the pull request goes to. */
  private get target(): string {
    return process.env.GITHUB_BASE_REF || this.defaultBranches()[0]!;
  }

  /** Whether the app that was asked can have less than the files here. */
  get isBehindFiles(): boolean {
    return this.merged !== undefined;
  }

  /**
   * What to say about a page that is gone here. It is only excused with proof that a branch which is not merged
   * added it. Everything else, such as a page that nobody had saved before, could have been lost here.
   * One that still `answers` cannot be pruned before it is excluded.
   */
  async gone(manifest: BaselineManifest | null, page: string, answers = false): Promise<Gone> {
    const addedPage = () => loadSibling<typeof AddedPage>('added-page', 'storage/added-page');
    if (this.merged && (await addedPage()).mergeAddsPage(this.cwd, this.tip, page)) return { note: this.mergeFirst(this.target, `${this.target} has a file for it that this branch does not have`) };
    const all = this.savedFrom(manifest, page);
    // Any baseline that is from here is enough: then the page was here.
    if (all.some(({ origin }) => origin.at === 'here')) return { note: this.goneHere(manifest, page, answers) };
    const main = all.map(({ origin }) => this.mainOf(origin)).find(Boolean);
    if (main) return { note: this.mergeFirst(main) };
    const doubt = all.find(({ origin }) => origin.at === 'unknown')?.origin;
    if (doubt || !all[0]) return { note: `${unknownOriginNote(doubt ?? { at: 'unknown' })}${this.wayOut(manifest, page, doubt, answers)}` };
    const { branch } = all[0].origin as Extract<Origin, { at: 'elsewhere' }>;
    if (all.every(({ savedFrom }) => savedFrom!.addedLater && !savedFrom!.uncommitted)) {
      const { addsPage } = await addedPage();
      if (all.every(({ savedFrom }) => addsPage(this.cwd, savedFrom!.commit, page, this.branchFiles))) return { leftOut: elsewhereReason(branch) };
    }
    return { note: ` Its baseline was saved on branch ${branch}, which is not merged, but nothing proves that the page is new there.${this.wayOut(manifest, page, all[0].origin, answers)}` };
  }

  /** For a page that answers here, but that no link or file of this run leads to. Nothing when it is from here. */
  async elsewhereNote(manifest: BaselineManifest | null, page: string): Promise<string | undefined> {
    if (this.savedFrom(manifest, page).every(({ origin }) => origin.at === 'here' || (origin.at === 'unknown' && !origin.branch))) return undefined;
    const gone = await this.gone(manifest, page, true);
    if ('note' in gone) return `Nothing here leads to this page.${gone.note}`;
    // A prune keeps it for that branch, so there is nothing to say about one.
    return `Nothing here leads to this page. Most likely it does not exist here: ${gone.leftOut}.${this.untilMerged(manifest, page, this.savedFrom(manifest, page)[0]!.origin)}`;
  }

  /** What to say about a page that was here for sure. */
  goneHere(manifest: BaselineManifest | null, page: string, answers = false): string {
    return ` If it is gone on purpose, ${answers ? `leave it out with ${this.exclude(manifest, page)}, and then ` : ''}${pruneAdvice(this.config, this.savedFrom(manifest, page).some(({ origin }) => this.needsConfirm(origin)))}.`;
  }

  private savedFrom(manifest: BaselineManifest | null, page: string): { savedFrom?: SavedFrom; origin: Origin }[] {
    return Object.values(manifest?.routes?.[page]?.snapshots ?? {}).map(({ savedFrom }) => ({ savedFrom, origin: this.of(savedFrom) }));
  }

  private mergeFirst(main: string, why = `Its baseline was saved on ${main} after this branch began`): string {
    const built = this.merged ? ', and the address that was checked shows only this branch' : '';
    return ` ${why}${built}. Merge ${main} into this branch.`;
  }

  /** What to do about a page that is another branch's. */
  private untilMerged(manifest: BaselineManifest | null, page: string, origin: Origin | undefined): string {
    const branch = origin && 'branch' in origin ? origin.branch : undefined;
    return branch ? ` If it is, merge ${branch}, or leave the page out here until then: ${this.exclude(manifest, page)}.` : '';
  }

  /** What a person can do now about a page that can be another branch's. */
  private wayOut(manifest: BaselineManifest | null, page: string, origin: Origin | undefined, answers: boolean): string {
    const until = this.untilMerged(manifest, page, origin);
    const first = answers ? `leave it out with ${until ? 'that setting' : this.exclude(manifest, page)}, and then ` : '';
    return `${until} If the page is gone for good, ${first}${pruneAdvice(this.config, origin !== undefined && this.needsConfirm(origin))}.`;
  }

  /** Whether `prune-baselines` asks for `--confirm-gone` before it removes a baseline from there. */
  needsConfirm(origin: Origin): boolean {
    return origin.at === 'elsewhere' || (origin.at === 'unknown' && origin.from !== undefined);
  }

  /** The main branch, when it is the one that has the work behind a baseline. */
  mainOf(origin: Origin): string | undefined {
    const names = origin.at === 'elsewhere' ? [origin.branch, ...origin.tips.map(shortName)] : origin.at === 'unknown' && origin.branch ? [origin.branch] : [];
    const main = [...(this.merged ? [this.target] : []), ...this.defaultBranches()];
    return names.find((name) => main.includes(name));
  }

  /** Where the work behind a baseline is. A cautious reading: a baseline that can be another branch's is not 'here'. */
  of(from: SavedFrom | undefined): Origin {
    // A manifest is a file, so what is in it is not passed to git unchecked.
    if (!from || !isCommit(from.commit)) return { at: 'unknown' };
    const key = JSON.stringify(from);
    let origin = this.seen.get(key);
    if (!origin) {
      origin = this.find(from);
      // The merge of the pull request brought it, so it is on the branch that the request goes to.
      if (origin.at !== 'here' && this.merged?.of(from).at === 'here') origin = { at: 'elsewhere', branch: this.target, tips: [] };
      this.seen.set(key, origin);
    }
    return origin;
  }

  private find(from: SavedFrom): Origin {
    const { commit, branch } = from;
    const unknown: Origin = { at: 'unknown', from };
    if (this.git('cat-file', '-e', `${commit}^{commit}`) === undefined) return unknown;
    if (this.isIn(commit, this.tip)) {
      if (!from.uncommitted || !branch) return { at: 'here' };
      // The page was not in this commit yet, but in the next one of its branch.
      for (const tip of [`refs/heads/${branch}`, `refs/remotes/${baselineRemote(this.git) ?? 'origin'}/${branch}`]) {
        const next = lines(this.git('rev-list', '--first-parent', '--reverse', `${commit}..${tip}`, '--'))[0];
        if (next && this.isIn(commit, tip) && !this.isIn(next, this.tip) && !this.wasMerged(tip)) return this.elsewhere(from, branch, [tip]);
      }
      return { at: 'here' };
    }
    // Part of the history is missing, so the way between the two can be in that part.
    if (this.git('rev-parse', '--is-shallow-repository') !== 'false') return unknown;
    const tips = branchesIn(this.git('for-each-ref', '--format=%(refname)', '--contains', commit, 'refs/heads', 'refs/remotes'));
    // After a squash, no branch has the old commit once the merged branch is deleted. While it is
    // there, its changes tell.
    if (tips.length === 0 || tips.some((tip) => this.wasMerged(tip))) return { at: 'here' };
    const names = tips.map(shortName);
    return this.elsewhere(from, branch && names.includes(branch) ? branch : names[0]!, tips);
  }

  /** A squash of a branch has other changes than the branch when somebody changed lines close to them, or when the branch went on. */
  private elsewhere(from: SavedFrom, branch: string, tips: string[]): Origin {
    const base = this.git('merge-base', this.tip, tips[0]!);
    const theirs = base && touched(this.git, base, tips[0]!);
    const ours = base && touched(this.git, base, this.tip);
    const here = new Set(ours);
    if (!theirs || !ours || theirs.some((file) => here.has(file))) return { at: 'unknown', from, branch };
    return { at: 'elsewhere', branch, tips };
  }

  private isIn(commit: string, tip: string): boolean {
    return this.git('merge-base', '--is-ancestor', commit, tip) !== undefined;
  }

  /** Names that the main branch of this repository can have. Any of them that exists counts. */
  private defaultBranches(): string[] {
    const remote = this.git('symbolic-ref', '--quiet', `refs/remotes/${baselineRemote(this.git) ?? 'origin'}/HEAD`);
    return [remote && shortName(remote), this.git('config', 'init.defaultBranch'), 'main', 'master'].filter((name): name is string => Boolean(name));
  }

  /** True when HEAD has the changes of a branch, but as other commits: after a rebase, or a squash into one. */
  private wasMerged(tip: string): boolean {
    const base = this.git('merge-base', this.tip, tip);
    // A branch without a change, such as one with an empty commit, leaves no trace that tells.
    if (!base || this.git('diff', '--quiet', base, tip) !== undefined) return false;
    const isHere = (commit: string): boolean => {
      const found = lines(this.git('cherry', this.tip, commit));
      return found.length > 0 && found.every((line) => line.startsWith('- '));
    };
    if (isHere(tip)) return true;
    const squashed = this.git(
      '-c', 'user.name=Frontguard', '-c', 'user.email=frontguard@local', '-c', 'commit.gpgsign=false',
      'commit-tree', `${tip}^{tree}`, '-p', base, '-m', 'squash',
    );
    return isCommit(squashed) && isHere(squashed);
  }
}

/** Says in a few words what is not known about a page that is gone. */
export function unknownOriginNote(origin: Origin): string {
  if (origin.at !== 'unknown') return '';
  const { from, branch } = origin;
  if (!from) return ' It can also be a page of another branch that is not merged.';
  if (branch) return ` Its baseline was saved on branch ${branch}, and commits here change the same files, so that branch can be merged in part.`;
  return (
    ` Its baseline was saved${from.branch ? ` on branch ${from.branch}` : ''} from commit ${from.commit.slice(0, 7)}, which this clone does not have or cannot place, ` +
    'so it can also be a page of a branch that is not merged. Fetch the whole history to know: fetch-depth: 0 in CI, or `git fetch --unshallow`.'
  );
}

/** Why a page of another branch is not checked here. */
export const elsewhereReason = (branch: string): string => `its baseline was saved on branch ${branch}, which is not merged`;
