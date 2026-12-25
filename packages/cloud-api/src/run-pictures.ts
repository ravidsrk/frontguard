/**
 * The pictures of a run by page, and which of them somebody can still save as a baseline. The dashboard
 * offers exactly these, and an approval saves only what was chosen from them.
 *
 * @module run-pictures
 */

import type { ScreenshotRecord } from './db/store.js';
import { isRegression, isResultError, NO_COMPARISON_ERROR } from './outcome.js';
import type { Run, RunResult } from './types.js';

/** Tells one page at one size in one browser from another. */
export const screenshotGroupKey = (s: Pick<ScreenshotRecord, 'route' | 'viewport' | 'browser'>): string =>
  JSON.stringify([s.route, s.viewport, s.browser]);

/** What a run has of one page at one size in one browser. */
export interface PagePictures {
  /** Never empty. */
  shots: ScreenshotRecord[];
  result?: RunResult;
  /** The page differs from its baseline, so a person answers about the difference. */
  diff?: ScreenshotRecord;
  /** The page has a picture that nothing was compared with, because its baseline was not there. */
  notCompared: boolean;
  /** The picture that a yes would save now, when the page has no difference to answer about. */
  toSave?: ScreenshotRecord;
}

/** The screenshot that an answer about this page is kept with. */
export const askedAbout = ({ diff, shots }: PagePictures): ScreenshotRecord => diff ?? shots.find(({ type }) => type === 'current') ?? shots[0]!;

/** Whether the pictures of this page are baselines. */
export const isSaved = (run: Run | null | undefined, { shots }: PagePictures): boolean =>
  Boolean(run?.baselinesApproved) && shots.some((shot) => !shot.leftOut);

/** The page was compared, and looks different. */
const isChanged = (result: RunResult | undefined): boolean => result?.status === 'changed' || (result !== undefined && isRegression(result));

/** The run's own picture of a changed page was not stored. The one it was compared with must not count as new. */
export const hasNoPicture = ({ diff, shots, result }: Pick<PagePictures, 'diff' | 'shots' | 'result'>): boolean =>
  (diff !== undefined || isChanged(result)) && !shots.some((shot) => shot.type === 'current');

export type PictureName = Pick<ScreenshotRecord, 'route' | 'viewport' | 'browser'>;

/** Which page, size and browser it is, for an answer of the API. */
export const pictureName = ({ shots: [shot] }: PagePictures): PictureName => ({
  route: shot!.route, viewport: shot!.viewport, browser: shot!.browser,
});

/** The changed pages of a run of which no picture at all was stored. */
export const changedWithoutPictures = (run: Run, pages: readonly PagePictures[]): PictureName[] =>
  (run.results ?? [])
    .filter((result) => isChanged(result) && !pages.some((page) => page.result === result))
    .map(({ route, viewport, browser }) => ({ route: route ?? '/', viewport: viewport ?? 0, browser: browser ?? run.browsers?.[0] ?? 'chromium' }));

/** The pages of a run that have a picture, in the order of the pictures. */
export function picturesOfRun(run: Run | null | undefined, screenshots: readonly ScreenshotRecord[]): PagePictures[] {
  const groups = new Map<string, ScreenshotRecord[]>();
  for (const shot of screenshots) {
    const key = screenshotGroupKey(shot);
    groups.set(key, [...(groups.get(key) ?? []), shot]);
  }
  const isFinished = run?.status === 'completed' || (run?.status === 'failed' && run.error === NO_COMPARISON_ERROR);
  return [...groups.values()].map((shots) => {
    const { route, viewport, browser } = shots[0]!;
    const sameSize = run?.results?.filter((r) => r.route === route && r.viewport === viewport) ?? [];
    const result = sameSize.find((r) => !r.browser || !browser || r.browser === browser) ?? sameSize[0];
    const diff = shots.find((s) => s.type === 'diff');
    const notCompared = !diff && result !== undefined && isResultError(result);
    // Only what the run took itself can stand for a page that was not compared.
    const picture = shots.find((s) => s.type === 'current') ?? (notCompared ? undefined : shots.find((s) => s.type === 'baseline'));
    const isSaved = run?.baselinesApproved && !picture?.leftOut;
    const canSave = isFinished && !diff && !isSaved && result?.status !== 'pass' && !hasNoPicture({ shots, result });
    return { shots, result, diff, notCompared, ...(canSave && picture ? { toSave: picture } : {}) };
  });
}
