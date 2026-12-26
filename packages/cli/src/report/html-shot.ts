/**
 * One captured shot (route × viewport × browser × mode) in the HTML report:
 * the finding, the images and the details panel.
 *
 * @module report/html-shot
 */

import type { DiffCluster, DiffResult, RunResult } from '../core/types.js';
import {
  MARK_SVG,
  badge,
  breakable,
  escapeHtml,
  formatPercent,
  plural,
  pngSize,
  safeCssToken,
  statusIcon,
} from './html-util.js';
import { findShift, type Shift } from './shift.js';
import { limitOf } from './verdict.js';
import { CLI_COMMAND, errorText, oneLineError, shortId } from '../utils/text.js';

/** Resolves an image buffer to a `src` value. `name` is a unique filename stem. */
export type ImageResolver = (buf: Buffer | undefined, name: string) => string;

export interface Shot {
  /** Element id and image filename stem. `review.json` builds the same stem. */
  id: string;
  diff: DiffResult;
}

const STATUS_WORD: Record<string, string> = {
  pass: 'Passed',
  changed: 'Changed, but not enough to fail',
  regression: 'Regression',
  new: 'New page',
  error: 'Error',
  flaky: 'Flaky',
};

type CaptureOf = Pick<DiffResult, 'viewport' | 'mode'> & Partial<Pick<DiffResult, 'design'>> & { browser?: DiffResult['browser'] };

/** What tells screenshots of one page and size apart: the browser, if the run used several, the mode, and a design. */
export function captureVariant({ browser, mode, design }: Omit<CaptureOf, 'viewport'>, result: RunResult): string[] {
  const severalBrowsers = new Set(result.diffs.map((d) => d.browser)).size > 1;
  return [severalBrowsers ? browser : undefined, mode, design && 'design'].filter((part): part is string => Boolean(part));
}

/** `390 px`, plus the browser and mode only when the run used more than one. */
export function captureName(shot: CaptureOf, result: RunResult): string {
  return [`${shot.viewport} px`, ...captureVariant(shot, result)].join(', ');
}

/** Short text for the list on the left. */
export function shotSummary(diff: DiffResult, result: RunResult): string {
  switch (diff.status) {
    case 'regression':
    case 'changed':
      return `${formatPercent(diff.diffPercentage)} ${diff.design ? 'differ' : 'changed'}`;
    case 'new':
      return result.baselineUpdate ? 'saved' : 'new';
    case 'error':
      return 'error';
    case 'flaky':
      return 'flaky';
    default:
      return 'match';
  }
}

/** What moved the rest of the page, if this shot is one that says so. */
export const shiftOf = (diff: DiffResult): Shift | null =>
  !diff.design && (diff.status === 'regression' || diff.status === 'changed') ? findShift(diff.baselineImage, diff.currentImage) : null;

export function renderShot(
  shot: Shot,
  siblings: readonly Shot[],
  result: RunResult,
  resolveImage: ImageResolver,
  /** The report opens on this one, so its pictures must not wait. */
  first = false,
): string {
  const { diff, id } = shot;
  const before = diff.design ? 'Design' : 'Baseline';
  const path = escapeHtml(diff.route.path);
  const name = captureName(diff, result);
  const label = escapeHtml(`${diff.route.path} at ${name}`);
  const baseline = image(diff.baselineImage, `${id}_baseline`, `${before} of ${diff.route.path} at ${name}`, resolveImage, first);
  const current = image(diff.currentImage, `${id}_current`, `Current ${diff.route.path} at ${name}`, resolveImage, first);
  const diffImg = image(diff.diffImage, `${id}_diff`, `Changed pixels of ${diff.route.path} at ${name}`, resolveImage);
  const canCompare = Boolean(baseline && current);
  const both = [diff.baselineImage, diff.currentImage].map(pngSize);
  const widest = Math.max(...both.map((size) => size?.width ?? 0));
  // Of the box that holds both versions. A sheet of paper limits its height.
  const slim = Number((widest / Math.max(1, ...both.map((size) => size?.height ?? 0))).toFixed(5));
  const clusters = diff.clusters ?? [];
  const shift = shiftOf(diff);
  const details = renderDetails(shot, result);
  // A model's explanation or a suggested fix is worth showing without a click.
  const openDetails = Boolean(diff.aiAnalysis ?? diff.suggestedFix ?? diff.aiError) || diff.stability?.settled === false;

  const sizes = siblings.length > 1
    ? `<div class="sizes" role="group" aria-label="Sizes of this page">${siblings
        .map((s) => `<a href="#${s.id}"${s.id === id ? ' aria-current="true"' : ''}>${statusIcon(s.diff.status)}${escapeHtml(captureName(s.diff, result))}</a>`)
        .join('')}</div>`
    : `<div class="sizes"><span>${escapeHtml(name)}</span></div>`;

  return `<article class="shot${openDetails ? ' show-details' : ''}" id="${id}" data-status="${safeCssToken(diff.status)}" data-route="${path}" data-label="${label}" data-summary="${escapeHtml(shotSummary(diff, result))}" data-change="${escapeHtml(changeKey(diff))}" data-before="${before}" data-view-mode="side-by-side" aria-labelledby="${id}-title">
  <header class="shot-head">
    <div class="shot-title${siblings.length > 1 && diff.route.path.length > 40 ? ' is-long' : ''}">
      <h2 id="${id}-title">${breakable(diff.route.path)}</h2>
      ${sizes}
    </div>
    <p class="finding">${statusIcon(diff.status)} <span class="sr-only">${diff.design && diff.status === 'changed' ? 'Differs from the design' : (STATUS_WORD[diff.status] ?? '')}.</span> ${renderFinding(diff, result)}${shift ? ` ${renderShift(shift)}` : ''}</p>
    ${renderToolbar({ canCompare, hasDiff: Boolean(diffImg), hasImage: Boolean(current), areas: clusters.length, details: details !== '', openDetails, before: before.toLowerCase() })}
  </header>
  <div class="shot-body">
    <div class="stage" tabindex="0" role="region" aria-label="Screenshots of ${label}">
      ${current || baseline ? `<div class="panes"${widest > 0 ? ` style="--widest:${widest}px;--slim:${slim}"` : ''}>
        ${baseline ? pane('baseline', before, baseline, areaLayer(diff, diff.baselineImage, shift && shift.by < 0 ? shift : null), diff.baselineImage, widest) : ''}
        ${current ? pane('current', canCompare ? 'Current' : 'This run', current, areaLayer(diff, diff.currentImage, shift && shift.by > 0 ? shift : null) + (canCompare ? `<div class="seam" aria-hidden="true">${MARK_SVG}</div>` : ''), diff.currentImage, widest) : ''}
        ${diffImg ? pane('diff', 'Changed pixels', diffImg, areaLayer(diff, diff.diffImage), diff.diffImage, widest) : ''}
      </div>` : renderBlank(diff)}
    </div>
    ${details ? `<aside class="details" tabindex="0" aria-label="Details of ${label}">${details}</aside>` : ''}
  </div>
</article>`;
}

/** One or two plain sentences: what happened, and why it does or doesn't count. */
function renderFinding(diff: DiffResult, result: RunResult): string {
  const limit = limitOf(diff, result) * 100;
  const limitText = `${Number(limit.toFixed(4))}%`;
  if (diff.design) {
    return diff.status === 'pass'
      ? '<strong>Matches the design.</strong>'
      : `<strong>${formatPercent(diff.diffPercentage)} of pixels differ from the design.</strong> The tolerance is ${limitText}. This does not fail the run.`;
  }
  const changed = `<strong>${formatPercent(diff.diffPercentage)} of pixels changed</strong>`;

  switch (diff.status) {
    case 'regression': {
      const within = diff.diffPercentage <= limit && diff.windowMax !== undefined;
      return `${changed}${renderAreaNames(diff.clusters ?? [])}. ${
        within
          ? `That is within the ${limitText} limit, but it is packed into one spot, so it counts.`
          : `The limit is ${limitText}.`
      }`;
    }
    case 'changed':
      if (diff.ssimOverride) {
        return `${changed}${renderAreaNames(diff.clusters ?? [])}. That is over the ${limitText} limit, but the shapes are the same and no color changed clearly, so it does not fail the run.`;
      }
      return `${changed}${renderAreaNames(diff.clusters ?? [])}. That is within the ${limitText} limit, so it does not fail the run.`;
    case 'new':
      if (result.baselineUpdate) return '<strong>Saved as the baseline.</strong> Later runs compare against this image.';
      return '<strong>There is no baseline for this page yet</strong>, so nothing was compared.';
    case 'error':
      return `<strong>This shot could not be compared.</strong>${diff.error ? ` ${escapeHtml(errorText(diff.error)).replace(/`([^`\n]+)`/g, '<code>$1</code>')}` : ''}`;
    case 'flaky':
      return `<strong>Repeated captures did not agree</strong>, so this shot is not a reliable signal. ${changed}.`;
    default:
      return diff.comparisonMethod === 'byte-identical'
        ? '<strong>Identical to its baseline</strong>, byte for byte.'
        : '<strong>Matches its baseline.</strong>';
  }
}

function renderShift({ at, by }: Shift): string {
  return `Everything below ${at.toLocaleString('en-US')} px moved ${by > 0 ? 'down' : 'up'} by ${Math.abs(by)} px.`;
}

/** The same for shots in which the same elements changed, so that one answer can do for all of them. */
function changeKey(diff: DiffResult): string {
  const clusters = diff.clusters ?? [];
  const names = clusters.map((c) => c.targetSelector);
  return diff.status === 'regression' && names.length > 0 && names.every(Boolean)
    ? [...new Set(names)].sort().join(' | ')
    : '';
}

function renderAreaNames(clusters: readonly DiffCluster[]): string {
  if (clusters.length === 0) return '';
  const names = [...new Set(clusters.flatMap((c) => (c.targetSelector ? [c.targetSelector] : [])))];
  const shown = names.slice(0, 3).map((n) => `<code>${escapeHtml(n)}</code>`).join(', ');
  const rest = names.length > 3 ? ` and ${names.length - 3} more` : '';
  return `, in ${plural(clusters.length, 'area')}${shown ? `: ${shown}${rest}` : ''}`;
}

function renderToolbar(has: {
  canCompare: boolean;
  hasDiff: boolean;
  hasImage: boolean;
  areas: number;
  details: boolean;
  openDetails: boolean;
  /** What the left picture is. */
  before: string;
}): string {
  if (!has.hasImage && !has.details) return '<div class="toolbar"></div>';
  const mode = (value: string, text: string): string =>
    `<button type="button" class="view-mode-btn" data-view-mode="${value}" aria-pressed="${value === 'side-by-side'}">${text}</button>`;
  const modes = has.canCompare
    ? `<div class="seg" role="group" aria-label="How to compare">
        ${mode('side-by-side', 'Side by side')}${mode('swipe', 'Swipe')}${mode('flip', 'Flip')}${mode('onion', 'Fade')}${has.hasDiff ? mode('diff', '<span class="long">Changed pixels</span><span class="short">Pixels</span>') : ''}
      </div>
      <label class="slider slider-swipe"><input type="range" class="swipe-slider" min="0" max="100" step="0.5" value="50" aria-label="Where ${has.before} ends and current begins"></label>
      <label class="slider slider-onion"><input type="range" class="onion-slider" min="0" max="100" value="50" aria-label="How much of the current screenshot shows"></label>
      <button type="button" class="tool flip-btn" data-action="flip">Show ${has.before}</button>`
    : '';
  const jump = has.areas > 0 && has.hasImage
    ? `<div class="jump${has.areas > 1 ? '' : ' jump-one'} push" role="group" aria-label="Changes on this page">${
        has.areas > 1
          ? `<button type="button" class="tool" data-action="prev" aria-label="Previous change">‹</button>
        <span>Change 1 of ${has.areas}</span><code class="jump-name"></code>
        <button type="button" class="tool" data-action="next" aria-label="Next change">›</button>`
          : '<button type="button" class="tool" data-action="next">Show change</button>'
      }</div>
      <button type="button" class="tool toggle-bboxes-btn" data-action="outlines" aria-pressed="true">Outlines</button>`
    : '<span class="push"></span>';
  return `<div class="toolbar view-mode-toolbar js-only" role="toolbar" aria-label="View">
      ${modes}
      ${jump}
      ${has.hasImage ? '<button type="button" class="tool wide-only" data-action="zoom" aria-pressed="false" aria-label="1:1, actual size"><span class="long">Actual size</span><span class="short">1:1</span></button>' : ''}
      ${has.details ? `<button type="button" class="tool" data-action="details" aria-pressed="${has.openDetails}">Details</button>` : ''}
    </div>`;
}

function image(
  buffer: Buffer | undefined,
  name: string,
  alt: string,
  resolveImage: ImageResolver,
  first = false,
): string {
  const src = escapeHtml(resolveImage(buffer, name));
  if (!src) return '';
  const size = pngSize(buffer);
  const dims = size ? ` width="${size.width}" height="${size.height}"` : '';
  return `<img src="${src}" alt="${escapeHtml(alt)}"${dims} ${first ? 'fetchpriority="high"' : 'loading="lazy"'} draggable="false">`;
}

/** `widest` is the width of the wider version. The views that put one over the other show both at the same scale. */
function pane(kind: string, caption: string, img: string, layers: string, buffer: Buffer | undefined, widest: number): string {
  const size = pngSize(buffer);
  const style = size ? ` style="--share:${Number((size.width / Math.max(size.width, widest)).toFixed(5))};--ratio:${size.width}/${size.height}"` : '';
  return `<figure class="pane pane-${kind}"${style}><figcaption>${caption}</figcaption><div class="frame">${img}${layers}</div></figure>`;
}

/** Outlines sit just outside each change and never tint it, so the colors stay judgeable. */
function areaLayer(diff: DiffResult, buffer: Buffer | undefined, shift: Shift | null = null): string {
  const clusters = diff.clusters ?? [];
  const size = pngSize(buffer);
  if (clusters.length === 0 || !size) return '';
  const pct = (value: number, of: number): string => `${((value / of) * 100).toFixed(3)}%`;
  const boxes = clusters.map((c, i) => {
    const { x, y, width, height } = c.bbox;
    return `<div class="area${i === 0 ? ' is-current' : ''}" data-area="${c.id}" data-selector="${escapeHtml(c.targetSelector ?? '')}" data-size="${width}×${height}" data-at="${x},${y}" style="left:${pct(x, size.width)};top:${pct(y, size.height)};width:${pct(width, size.width)};height:${pct(height, size.height)}"></div>`;
  });
  if (shift) {
    const room = Math.abs(shift.by);
    boxes.push(`<i class="shift" style="top:${pct(shift.at, size.height)};height:${pct(room, size.height)}"><b>${room} px ${shift.by > 0 ? 'added' : 'taken away'}</b></i>`);
  }
  return `<div class="areas-layer" aria-hidden="true">${boxes.join('')}</div>`;
}

function renderBlank(diff: DiffResult): string {
  if (diff.status === 'error') {
    return '<div class="blank"><h3>No screenshot for this shot</h3><p>Check that the page loads at the address in your config, then run Frontguard again.</p></div>';
  }
  return '<div class="blank"><h3>Nothing to review here</h3><p>Images are kept only for shots that changed, so there is no screenshot of this one in the report.</p></div>';
}

function renderDetails(shot: Shot, result: RunResult): string {
  const { diff } = shot;
  return [
    renderAnalysis(diff),
    renderFix(shot),
    renderNotes(diff),
    renderAreas(diff.clusters ?? []),
    renderCapture(diff, result),
  ].join('');
}

function renderAnalysis(diff: DiffResult): string {
  if (diff.aiAnalysis) {
    const ai = diff.aiAnalysis;
    return `<section>
      <h3>AI analysis ${badge(ai.severity)}</h3>
      <p>${escapeHtml(ai.explanation)}</p>
      ${ai.suggestedFix && !diff.suggestedFix ? `<p><strong>Suggested fix:</strong> ${escapeHtml(ai.suggestedFix)}</p>` : ''}
      <p>Classified as ${escapeHtml(ai.classification.replace(/_/g, ' '))}, ${Math.round(ai.confidence * 100)}% confident. This is advice. Pixels decide the result.</p>
    </section>`;
  }
  if (diff.aiError) {
    return `<section><h3>The AI analysis did not run</h3><p>${escapeHtml(diff.aiError)}</p><p>The result above comes from pixels, so it still counts.</p></section>`;
  }
  return '';
}

function renderFix(shot: Shot): string {
  const { diff } = shot;
  if (!diff.suggestedFix) return '';
  const fix = diff.suggestedFix;
  const verified = diff.fixVerification?.verified;
  const state = verified === true ? 'verified' : verified === false ? 'unverified' : 'suggested';
  const text = { verified: '✓ Verified', unverified: 'Not verified', suggested: 'Not tested yet' }[state];
  const patchId = `patch-${shot.id}`;
  return `<section class="fix-panel fix-${state}">
      <h3>Suggested fix <span>${text}</span></h3>
      <p>${escapeHtml(fix.explanation)}</p>
      ${diff.fixVerification?.error ? `<p>${escapeHtml(oneLineError(diff.fixVerification.error))}</p>` : ''}
      ${fix.target ? `<p>Applies to <code>${escapeHtml(fix.target)}</code></p>` : ''}
      <pre class="fix-code" tabindex="0"><code id="${patchId}">${escapeHtml(fix.patch)}</code></pre>
      <p>${Math.round(fix.confidence * 100)}% confident${fix.category === 'other' ? '' : ` (${escapeHtml(fix.category)})`}.</p>
      ${fix.patternId ? `<p>Good or bad? Record it with <code>${CLI_COMMAND} accept-fix ${escapeHtml(shortId(fix.patternId))}</code> or <code>reject-fix</code>.</p>` : ''}
      <button class="btn copy-fix-btn js-only" data-copy-from="${patchId}" type="button">Copy fix</button>
    </section>`;
}

function renderNotes(diff: DiffResult): string {
  const notes: string[] = [];
  if (diff.stability && !diff.stability.settled) {
    const where = (diff.stability.motionClusters ?? [])
      .map((m) => `<code>(${m.bbox.x}, ${m.bbox.y}, ${m.bbox.width}×${m.bbox.height})</code>`)
      .join(', ');
    notes.push(
      `<p class="stability-banner"><strong>The page was still moving.</strong> After ${plural(diff.stability.attempts, 'attempt')} it had ${(diff.stability.unstableRatio * 100).toFixed(2)}% unstable pixels${where ? `, at ${where}` : ''}.</p>`,
    );
  }
  if (diff.dimensionNote) notes.push(`<p>${escapeHtml(diff.dimensionNote)}</p>`);
  if (diff.aiSkipped === 'budget') notes.push('<p>AI analysis was skipped because the call limit was reached.</p>');
  return notes.length > 0 ? `<section><h3>Notes</h3>${notes.join('')}</section>` : '';
}

function renderAreas(clusters: readonly DiffCluster[]): string {
  if (clusters.length === 0) return '';
  const score = (value: number | undefined): string =>
    value === undefined ? 'not measured' : `${(value * 100).toFixed(1)}%`;
  const items = clusters.map((c, i) => `<div class="area-item">
        <h4>${i + 1}. ${c.targetSelector ? escapeHtml(c.targetSelector) : 'Unnamed area'}</h4>
        <dl>
          <dt>Position</dt><dd>${c.bbox.x}, ${c.bbox.y}</dd>
          <dt>Size</dt><dd>${c.bbox.width}×${c.bbox.height} px</dd>
          <dt>Pixels changed</dt><dd>${c.rawDiffPixels.toLocaleString('en-US')}</dd>
          <dt>Color similarity (Chroma SSIM)</dt><dd>${score(c.chromaSSIM)}</dd>
          <dt>Shape similarity (CW-SSIM)</dt><dd>${score(c.cwSSIM)}</dd>
        </dl>
      </div>`);
  return `<section class="clusters-panel"><h3>${plural(clusters.length, 'changed area')}</h3>${items.join('')}</section>`;
}

function renderCapture(diff: DiffResult, result: RunResult): string {
  const rows: Array<[string, string]> = [['Browser', String(diff.browser)]];
  const size = pngSize(diff.currentImage);
  if (!diff.currentImage) return '';
  if (size) rows.push(['Screenshot', `${size.width}×${size.height} px`]);
  if (diff.mode) rows.push(['Mode', diff.mode]);
  if (diff.ssim !== undefined) rows.push(['Whole page SSIM', `${(diff.ssim * 100).toFixed(1)}%`]);
  if (diff.stability?.settled) rows.push(['Settled after', plural(diff.stability.attempts, 'frame')]);
  if (diff.redactedCount) rows.push(['Hidden inputs', `${diff.redactedCount} redacted`]);
  if (diff.blockedRequestsCount) rows.push(['Blocked requests', String(diff.blockedRequestsCount)]);
  if (rows.length === 1 && result.diffs.every((d) => d.browser === diff.browser)) return '';
  return `<section><h3>Capture</h3><dl>${rows
    .map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`)
    .join('')}</dl></section>`;
}
