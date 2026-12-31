/**
 * The check that every run and every monitor check goes through once the sandbox has answered.
 *
 * A page is fine only when it was opened and compared with the baseline we expected. So what came back
 * is held against what was asked for, and whatever is not as expected counts as not compared, with
 * the reason. Nothing before this has to be trusted to have reported its own failures.
 *
 * @module expected-pages
 */

import { withoutSecretParams } from './cli/utils/redact.js';
import type { BaselineRestore, MissingBaseline } from './daytona-runner.js';
import { isBaselineComparison, isNewPage, isRegression, isResultError } from './outcome.js';
import { pageKey } from './page-spelling.js';
import type { Opens, Run, RunResult } from './types.js';

/** One picture: a page at one size in one browser. */
export interface Shot {
  route: string;
  viewport: number;
  browser: string;
}

/** What tells one picture from another. The spelling of the page does not. */
export const shotKey = ({ route, viewport, browser }: Shot): string =>
  pageKey(`${viewport} ${browser} ${route.startsWith('/') ? route : `/${route}`}`);

/** Every picture that a run has to take. */
export const shotsOfRun = (run: Pick<Run, 'routes' | 'viewports' | 'browsers'>): Shot[] =>
  run.routes.flatMap((route) =>
    run.viewports.flatMap((viewport) =>
      run.browsers.map((browser) => ({ route: typeof route === 'string' ? route : route.path, viewport, browser })),
    ),
  );

const SAVE_NEW = 'Save the new screenshot as its baseline.';

export const BASELINE_GONE = `The saved baseline of this page is gone from the image storage. ${SAVE_NEW}`;
export const BASELINE_REJECTED =
  'The look of this page was rejected, and there is no approved one to compare with. Save a picture in which it looks right.';
export const BASELINE_NOT_RESTORED = 'The saved baseline of this page could not be read. Run the check again first, and save the new screenshot only if that does not help';
export const NO_IMAGE_STORAGE = 'The saved baseline of this page could not be read, because this server has no image storage (SCREENSHOTS)';
const BASELINE_RENAMED = `This page has another name now, because only a secret in its address tells it from another page. No baseline has its name now. ${SAVE_NEW}`;
const BASELINE_LOST = `This page was checked before and has no baseline now. ${SAVE_NEW}`;
const ledElsewhere = (address: string): string =>
  `This address led to another site, ${address}, so the page was not checked. If the page needs a login, let Frontguard open it without one. If it has moved, use its new address.`;
/** Another check finds the same: somebody has to save a picture or change the address. */
export const isElsewhere = (error: string | undefined): boolean => error?.startsWith('This address led to another site, ') ?? false;
const NO_RESULT = 'The sandbox sent no result for this page';
const NOT_STORED = 'The new screenshot of this page could not be stored, so there is nothing to save as its baseline';
/** Reasons that another check may get over, or that nobody can by saving a picture. The others ask for the new picture. */
const NOT_READ = [BASELINE_NOT_RESTORED, NO_IMAGE_STORAGE];

/** The sandbox took a picture of this page, and a page without a stored one has lost it. No other error says that there was one. */
export const wasPictured = ({ error }: Pick<RunResult, 'error'>): boolean => [NOT_STORED, ...NOT_READ].some((reason) => error?.startsWith(reason));

/** The name of a page that only a secret tells from another one, without the hash of that secret (see `nameRoutes`). */
const nameWithoutHash = (route: string): string | undefined => /^(.+)[#-][0-9a-f]{8}$/.exec(route)?.[1];

/**
 * The pages with a secret in their address that have no baseline, while the same page has one under another name
 * that no page of this run has. Their secret was replaced, or they got or lost their hash, because that depends on
 * the other pages (see `nameRoutes`).
 */
export function renamedPages(shots: readonly Shot[], opens: Opens | undefined, found: ReadonlySet<string>, saved: readonly Shot[]): MissingBaseline[] {
  if (!opens) return [];
  const asked = new Set(shots.map(shotKey));
  // The paths come in the order of the pages. `/` is the address itself. A secret elsewhere says nothing about a page.
  const routes = [...new Set(shots.map((shot) => shot.route))];
  const withSecret = new Set(
    routes.filter((_, i) => {
      const path = opens.paths[i] === '/' ? opens.url : (opens.paths[i] ?? '');
      return withoutSecretParams(path) !== path;
    }),
  );
  const lost = new Set(
    saved.filter((shot) => !asked.has(shotKey(shot))).map((shot) => shotKey({ ...shot, route: nameWithoutHash(shot.route) ?? shot.route })),
  );
  return shots.flatMap((shot) => {
    const isMissing = withSecret.has(shot.route) && !found.has(shotKey(shot));
    const isRenamed = isMissing && lost.has(shotKey({ ...shot, route: nameWithoutHash(shot.route) ?? shot.route }));
    return isRenamed ? [{ ...shot, reason: BASELINE_RENAMED }] : [];
  });
}

/** A page as `shotKey` names it. */
const shotOf = (key: string): Shot => {
  const [, viewport, browser, route] = /^(\S+) (\S+) (.*)$/s.exec(key)!;
  return { route: route!, viewport: Number(viewport), browser: browser! };
};

/**
 * The pages of a run that have no baseline although they are not new, with the reason. This alone decides whether a
 * page is new: it is when nobody ever compared or answered about it (see `db/known-pages`). `missing` has the pages
 * whose reason is known already, and `found` those with a baseline.
 */
export function pagesNotNew(
  shots: readonly Shot[],
  { found, known, missing, opens }: { found: ReadonlySet<string>; known: ReadonlySet<string>; missing: readonly MissingBaseline[]; opens?: Opens },
): MissingBaseline[] {
  const reasons = new Map(missing.map((shot) => [shotKey(shot), shot]));
  const renamed = renamedPages(shots, opens, new Set([...found, ...known]), [...known].map(shotOf));
  for (const shot of renamed) if (!reasons.has(shotKey(shot))) reasons.set(shotKey(shot), shot);
  for (const shot of shots) {
    const key = shotKey(shot);
    if (known.has(key) && !found.has(key) && !reasons.has(key)) reasons.set(key, { ...shot, reason: BASELINE_LOST });
  }
  return [...reasons.values()];
}

/** What the sandbox says about a page. */
type Row = RunResult & { comparisonMethod?: string; landed?: string };

/**
 * The results of a run, in which each picture that was asked for is there. One that is not as it has to be
 * is an `error` with the reason: it is missing, it was not compared although it has a baseline, or it is
 * a first picture that was not stored. `stored` has the pictures that were stored, if the caller stores any,
 * and `leftOut` says why the CLI did not check a page.
 */
export function judgeResults<T extends Row>(
  run: Pick<Run, 'routes' | 'viewports' | 'browsers'>,
  answered: readonly T[],
  restore: Pick<BaselineRestore, 'baselines' | 'missing'> | undefined,
  notRestored: readonly MissingBaseline[] = [],
  stored?: ReadonlySet<string>,
  leftOut: Readonly<Record<string, string>> = {},
): Array<T | Row> {
  const keyOf = (row: Row) => shotKey({ route: row.route, viewport: row.viewport, browser: row.browser ?? run.browsers[0]! });
  const expected = new Set(restore?.baselines.map(shotKey));
  const missing = new Map([...(restore?.missing ?? []), ...notRestored].map((baseline) => [shotKey(baseline), baseline.reason]));

  /** Why this row does not say that the page is fine or not. */
  const problemOf = (row: Row): string | undefined => {
    if (isResultError(row) || isRegression(row)) return undefined;
    // Nobody has said yes to a picture of another site, and a monitor would keep it as its first baseline.
    if (isNewPage(row) && row.landed) return ledElsewhere(row.landed);
    const key = keyOf(row);
    const isStored = !stored || stored.has(key);
    const reason = missing.get(key);
    if (reason) return isStored || !isNewPage(row) || NOT_READ.includes(reason) ? reason : NOT_STORED;
    if (isBaselineComparison(row)) return undefined;
    if (expected.has(key)) return BASELINE_NOT_RESTORED;
    if (!isNewPage(row)) return `The sandbox sent a result that is not known: ${row.status}`;
    return isStored ? undefined : NOT_STORED;
  };

  const judged = answered.map((row): T | Row => {
    const error = problemOf(row);
    return error === undefined ? row : { ...row, status: 'error', comparisonMethod: undefined, error };
  });
  const there = new Set(answered.map(keyOf));
  const whyAbsent = (route: string) => (Object.hasOwn(leftOut, route) ? `This page was not checked, because ${leftOut[route]}` : NO_RESULT);
  const absent = shotsOfRun(run)
    .filter((shot) => !there.has(shotKey(shot)))
    .map((shot): Row => ({ ...shot, status: 'error', diffPercentage: 0, timestamp: new Date().toISOString(), error: whyAbsent(shot.route) }));
  return [...judged, ...absent];
}
