/**
 * The pictures of a run by page, and which of them somebody can still save as a baseline. The dashboard
 * offers exactly these, and an approval saves only what was chosen from them.
 *
 * The result of a page says what it is: a change to answer about, a new page, or one that was not compared. Its
 * pictures only say what there is to look at and to save, because each of the three can fail to be stored.
 *
 * @module run-pictures
 */

import type { ScreenshotRecord } from './db/store.js';
import { shotKey, wasPictured } from './expected-pages.js';
import { pageOf } from './monitor-screenshots.js';
import { isBaselineComparison, isChange, isNewPage, isResultError, NO_COMPARISON_ERROR } from './outcome.js';
import type { Run, RunResult } from './types.js';

/** Tells one page at one size in one browser from another. */
export const screenshotGroupKey: (shot: PictureName) => string = shotKey;

/** What a run has of one page at one size in one browser. */
export interface PagePictures {
  /** Never empty. */
  shots: ScreenshotRecord[];
  result?: RunResult;
  /** The page differs from its baseline, so a person says yes or no to it. */
  isChange: boolean;
  /** Nothing was compared with the page, because its baseline was not there or the page did not load. */
  notCompared: boolean;
  /** The picture that the run took itself, if it was stored. Nobody can accept a page without one. */
  own?: ScreenshotRecord;
  /** The picture that a yes would save now, when the page is no change to answer about. */
  toSave?: ScreenshotRecord;
}

/** The screenshot that an answer about this page is kept with. */
export const askedAbout = ({ shots }: Pick<PagePictures, 'shots'>): ScreenshotRecord =>
  shots.find(({ type }) => type === 'diff') ?? shots.find(({ type }) => type === 'current') ?? shots[0]!;

/** A picture of this page to look at. The copy that an approval makes of the new one is not what the page was compared with. */
export const pictureOf = ({ shots }: Pick<PagePictures, 'shots'>, type: ScreenshotRecord['type']): ScreenshotRecord | undefined => {
  const current = shots.find((shot) => shot.type === 'current');
  return shots.find((shot) => shot.type === type && (type !== 'baseline' || shot.r2Key !== current?.r2Key));
};

/** Whether the pictures of this page are baselines. */
export const isSaved = (run: Run | null | undefined, { shots }: PagePictures): boolean =>
  Boolean(run?.baselinesApproved) && shots.some((shot) => !shot.leftOut);

export type PictureName = Pick<ScreenshotRecord, 'route' | 'viewport' | 'browser'>;

/** Which page, size and browser it is, for an answer of the API. */
export const pictureName = ({ shots: [shot] }: PagePictures): PictureName => ({
  route: shot!.route, viewport: shot!.viewport, browser: shot!.browser,
});

/** The results of a run whose page has no picture at all, although the run took one: a change, a new page, or one that lost its baseline as well. */
export const resultsWithoutPictures = (run: Run, pages: readonly PagePictures[]): RunResult[] =>
  (run.results ?? []).filter((result) => (isChange(result) || isNewPage(result) || wasPictured(result)) && !pages.some((page) => page.result === result));

/** Which page, size and browser a result is about. */
export const nameOfResult = (run: Run, { route, viewport, browser }: RunResult): PictureName => ({
  route: route ?? '/', viewport: viewport ?? 0, browser: browser ?? run.browsers?.[0] ?? 'chromium',
});

/** The pages of a run that have a picture, in the order of the pictures. */
export function picturesOfRun(run: Run | null | undefined, screenshots: readonly ScreenshotRecord[]): PagePictures[] {
  const groups = new Map<string, ScreenshotRecord[]>();
  for (const shot of screenshots) {
    const key = screenshotGroupKey(shot);
    // Another picture of the same kind is from a run that had the page in two spellings. The newest one counts.
    const others = (groups.get(key) ?? []).filter(({ type, r2Key }) => type !== shot.type || r2Key === shot.r2Key);
    groups.set(key, [...others, shot]);
  }
  const isFinished = run?.status === 'completed' || (run?.status === 'failed' && run.error === NO_COMPARISON_ERROR);
  return [...groups.values()].map((shots) => {
    const { browser } = shots[0]!;
    const page = pageOf(shots[0]!);
    const sameSize = run?.results?.filter((r) => pageOf(r) === page) ?? [];
    const result = sameSize.find((r) => !r.browser || !browser || r.browser === browser) ?? sameSize[0];
    const of = (type: ScreenshotRecord['type']) => shots.find((shot) => shot.type === type);
    // A picture of the difference shows it too, for a run without results or a page that was compared.
    const isCompared = !result || isBaselineComparison(result);
    const state = {
      isChange: (result !== undefined && isChange(result)) || (isCompared && of('diff') !== undefined),
      notCompared: result !== undefined && isResultError(result),
    };
    // Runs from before December 2026 call the first picture of a page its baseline. Of any other page that is an older picture.
    const own = of('current') ?? (state.isChange || state.notCompared ? undefined : of('baseline'));
    const canSave = isFinished && !state.isChange && result?.status !== 'pass' && own && !(run.baselinesApproved && !own.leftOut);
    return { shots, result, ...state, own, ...(canSave ? { toSave: own } : {}) };
  });
}
