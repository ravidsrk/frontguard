/**
 * HTML report for Frontguard.
 *
 * Writes one HTML file with its styles and script inline, plus the
 * screenshots beside it. Nothing is loaded from the network.
 *
 * The page answers three questions in order: did anything change, what
 * changed, and what should I do about it.
 *
 * @module report/html
 */

import { createHash } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Reporter, PipelineStage, RunResult, DiffResult } from '../core/types.js';
import { loadReview } from '../cli/load-review.js';
import { approveInCiUrl, differsFromCi, fromAnotherSystem, isCi, setupNote } from '../utils/approve.js';
import { logger } from '../utils/logger.js';
import { redact } from '../utils/redact.js';
import { renderChecks, type CheckPage } from './html-checks.js';
import { captureName, renderShot, shiftOf, shotSummary, type ImageResolver, type Shot } from './html-shot.js';
import {
  MARK_SVG,
  breakable,
  escapeHtml,
  fontFace,
  formatSeconds,
  plural,
  readAsset,
  safeCssToken,
  statusIcon,
} from './html-util.js';
import { cutPages, cutPagesNote, designNote, notCheckedGroups, runFailed, tally, verdict, verdictNote } from './verdict.js';
import { arePushedByAction, beforePush, pushCommand } from '../storage/baseline-state.js';
import { baselineRemote, gitIn } from '../storage/saved-from.js';

// ---------------------------------------------------------------------------
// HTML Reporter
// ---------------------------------------------------------------------------

export class HTMLReporter implements Reporter {
  private errors: Error[] = [];

  constructor(private readonly delegate?: Reporter) {}

  get needsResult(): boolean | undefined {
    return this.delegate?.needsResult;
  }

  onStageStart(stage: PipelineStage, detail?: string): void {
    this.delegate?.onStageStart(stage, detail);
  }

  onStageProgress(stage: PipelineStage, current: number, total: number, detail?: string): void {
    this.delegate?.onStageProgress(stage, current, total, detail);
  }

  onStageComplete(stage: PipelineStage, detail?: string): void {
    this.delegate?.onStageComplete(stage, detail);
  }

  onError(error: Error): void {
    this.delegate?.onError(error);
    this.errors.push(error);
    logger.error(`Pipeline error captured for HTML report: ${redact(error.message)}`);
  }

  async onComplete(result: RunResult): Promise<void> {
    const began = performance.now();
    // The slow part, before anything is written. Ctrl-C is heard in between.
    for (const diff of result.diffs) {
      shiftOf(diff);
      await new Promise((done) => setImmediate(done));
    }
    await this.writeReport(result, result.config.outputDir);
    // The time that the terminal shows is the whole one.
    result.timing.total += Math.round(performance.now() - began);
    await this.delegate?.onComplete(result);
  }

  /**
   * Generate the report as one HTML string.
   *
   * @param result - The pipeline run result
   * @param resolveImage - Optional image resolver; defaults to inline base64 data URIs
   */
  generateReport(result: RunResult, resolveImage: ImageResolver = inlineImage): string {
    const shots = collectShots(result);
    const groups = groupShots(shots, result);
    const checks = renderChecks(result);
    const ordered = groups.flatMap((group) => group.routes.flatMap((route) => route.shots));
    // An error without a screenshot leaves nothing to accept, so it is listed but not asked about.
    const canReview = groups.some((group) => group.reviewable
      && group.routes.some((route) => route.shots.some((shot) => shot.diff.currentImage)));
    // Elsewhere, `review` would save baselines that do not fit the others.
    const approve = isCi() || fromAnotherSystem(result) ? approveInCiUrl(result) : undefined;
    // Without a login, because the address is cut and nothing would recognise the password in it.
    const address = result.config.baseUrl.replace(/^https?:\/\/(?:[^/?#]*@)?/, '').replace(/\/$/, '');

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(verdict(result))} · Frontguard</title>
<style>${fontFace()}${readAsset('report.css')}</style>
</head>
<body data-run="${result.baselineUpdate ? 'update' : 'compare'}" data-run-id="${runId(result)}" data-base-url="${escapeHtml(result.config.baseUrl)}"${approve ? ` data-approve-url="${approve}"` : ''}${isCi() ? ' data-from-ci="true"' : ''} data-remote="${escapeHtml(baselineRemote(gitIn(process.cwd())) ?? '')}">
${renderNotices(result, this.errors)}
<div class="layout">
  <nav class="rail" id="rail" aria-label="Report">
    <div class="rail-top">
      <p class="brand">${MARK_SVG} frontguard</p>
      <h1 class="verdict">${escapeHtml(verdict(result))}</h1>
      <p class="verdict-note">${escapeHtml([verdictNote(result), address].filter(Boolean).join(' '))}</p>
      ${canReview ? '<p class="progress js-only" id="progress"><span></span><progress value="0" max="1" aria-hidden="true"></progress></p>' : ''}
      ${shots.length + checks.length > 0 ? '<button type="button" class="btn rail-toggle js-only" data-action="rail" aria-expanded="false" aria-controls="rail">All shots</button>' : ''}
    </div>
    ${shots.length > 8 ? `<div class="rail-filter js-only">
      <div class="search"><input type="search" id="route-search" placeholder="Find a page" aria-label="Search routes"></div>
      ${canReview ? `<div class="seg" role="group" aria-label="Which shots to list">
        <button type="button" data-list="all" aria-pressed="true">All</button><button type="button" data-list="open" aria-pressed="false">Still to decide</button>
      </div>` : ''}
    </div>` : ''}
    <div class="rail-list">
      ${groups.map((group) => renderGroup(group, result)).join('\n      ')}
      ${checks.length > 0 ? renderCheckLinks(checks) : ''}
      <p class="empty-filter-state" id="empty-filter-state" hidden>No pages match</p>
    </div>
    <div class="rail-foot">
      ${canReview ? '<a class="btn js-only" id="next-steps-link" href="#next-steps">What to do next</a>' : ''}
      ${canReview ? `<button type="button" class="text-btn keys-btn js-only" data-action="keys">Keyboard shortcuts</button>
      <p class="no-js">To keep a change, ${approve
        ? `<a href="${approve}">save it as the baseline in CI</a>`
        : 'run <code>npx -p @frontguard/cli frontguard review --confirm-baselines</code>'}.</p>` : ''}
      ${renderTiming(result)}
    </div>
  </nav>
  <main class="main" id="main">
    ${canReview ? '' : renderOpening(result, ordered)}
    ${ordered.map((shot, i) => renderShot(shot, sizesOf(shots, shot.diff.route.path), result, resolveImage, i === 0)).join('\n    ')}
    ${checks.map((check) => check.html).join('\n    ')}
    ${canReview ? `<section class="page js-only" id="next-steps" tabindex="-1"><h2>Next steps</h2><div id="next-steps-body"></div></section>` : ''}
    ${renderDock()}
  </main>
</div>
<p class="sr-only" id="live" aria-live="polite"></p>
<script>${readAsset('report.client.js')}</script>
</body>
</html>`;
  }

  /**
   * Write `report.html`, the screenshots and `review.json`.
   *
   * Images go to `{outputDir}/images/` and are referenced by relative path.
   * If that folder cannot be created they are embedded as data URIs instead.
   */
  writeReport(result: RunResult, outputDir: string): Promise<void> {
    try {
      mkdirSync(outputDir, { recursive: true });
    } catch (err) {
      // On a read-only disk Node says that the folder does not exist.
      throw new Error(`Could not make the folder for the report, ${resolve(outputDir)}. Can this user write there? (${(err as Error).message})`, { cause: err });
    }

    let resolveImage: ImageResolver = inlineImage;
    const imagesDir = join(outputDir, 'images');

    try {
      mkdirSync(imagesDir, { recursive: true });

      resolveImage = (buf: Buffer | undefined, name: string): string => {
        if (!buf || buf.length === 0) return '';
        const filename = `${name}.png`;
        try {
          writeFileSync(join(imagesDir, filename), buf);
          return `images/${filename}`;
        } catch {
          // One image could not be written. Embed that one.
          return inlineImage(buf, name);
        }
      };

      logger.debug(`Writing report images to ${imagesDir}`);
    } catch {
      logger.debug('Could not create images directory, falling back to base64 data URIs');
    }

    const html = this.generateReport(result, resolveImage);
    const reportPath = join(outputDir, 'report.html');
    writeFileSync(reportPath, html, 'utf-8');
    logger.debug(`HTML report written to ${reportPath}`);
    return loadReview()
      .then((mod) => mod.writeReviewManifest(result, outputDir))
      .catch(() => {
        // A missing review module must not fail the HTML report.
      });
  }
}

const inlineImage: ImageResolver = (buf) =>
  buf && buf.length > 0 ? `data:image/png;base64,${buf.toString('base64')}` : '';

// ---------------------------------------------------------------------------
// Shots and groups
// ---------------------------------------------------------------------------

/** Filename-safe form of a route. `review-command.ts` builds the same names for `review.json`. */
function routeFragment(route: string): string {
  return route.replace(/[^a-zA-Z0-9]/g, '_').replace(/^_+/, '').slice(0, 60) || '_root';
}

function collectShots(result: RunResult): Shot[] {
  const paths = [...new Set(result.diffs.map((d) => d.route.path))];
  return paths.flatMap((path, routeIndex) =>
    result.diffs
      .filter((d) => d.route.path === path)
      .map((diff, diffIndex) => ({
        id: `${routeIndex}_${routeFragment(path)}_${diff.viewport}_${safeCssToken(String(diff.browser)) || 'browser'}_${diffIndex}`,
        diff,
      })),
  );
}

/** Every capture of one page, narrowest first. */
function sizesOf(shots: readonly Shot[], path: string): Shot[] {
  return shots
    .filter((shot) => shot.diff.route.path === path)
    .sort((a, b) => a.diff.viewport - b.diff.viewport);
}

interface Group {
  status: string;
  title: string;
  reviewable: boolean;
  count: number;
  routes: Array<{ path: string; shots: Shot[] }>;
}

/** Most urgent first. `review` accepts the reviewable ones. */
const GROUPS: Array<{ status: DiffResult['status']; title: string; reviewable: boolean; design?: true }> = [
  { status: 'regression', title: 'Regressions', reviewable: true },
  { status: 'error', title: 'Errors', reviewable: true },
  { status: 'new', title: 'New pages', reviewable: true },
  { status: 'flaky', title: 'Flaky', reviewable: false },
  { status: 'changed', title: 'Changed, but passed', reviewable: false },
  { status: 'changed', title: 'Different from the design', reviewable: false, design: true },
  { status: 'pass', title: 'Passed', reviewable: false },
];

function groupShots(shots: readonly Shot[], result: RunResult): Group[] {
  const largest = (list: readonly Shot[]): number => Math.max(...list.map((s) => s.diff.diffPercentage));
  return GROUPS.flatMap(({ status, title, reviewable, design }) => {
    const inGroup = shots.filter((shot) => shot.diff.status === status && (status === 'pass' || Boolean(shot.diff.design) === Boolean(design)));
    if (inGroup.length === 0) return [];
    const routes = [...new Set(inGroup.map((shot) => shot.diff.route.path))]
      .map((path) => ({ path, shots: sizesOf(inGroup, path) }))
      .sort((a, b) => largest(b.shots) - largest(a.shots));
    const saved = status === 'new' && result.baselineUpdate === true;
    return [{
      status,
      title: saved ? 'Saved baselines' : title,
      reviewable: reviewable && !saved,
      count: inGroup.length,
      routes,
    }];
  });
}

// ---------------------------------------------------------------------------
// Page parts
// ---------------------------------------------------------------------------

/** What the report opens on when no shot needs a decision. */
function renderOpening(result: RunResult, shots: readonly Shot[]): string {
  if (result.baselineUpdate || (result.judgements?.length ?? 0) > 0) return '';
  const { passed, warnings, design } = tally(result);
  if (shots.length === 0) {
    return `<section class="page" id="summary"><h2>There was nothing to compare</h2>
      <p>Add routes to your config, or pass --routes, then run Frontguard again.</p></section>`;
  }
  if (result.summary.errors > 0 || result.baselineRefusal) return '';
  // A budget or a strict setup check can fail a run in which every pixel matches.
  const outcome = runFailed(result) ? `${verdict(result)}, so the run fails.` : 'The run passes.';
  const changed = shots.find((shot) => shot.diff.status === 'changed');
  return `<section class="page" id="summary"><h2>There’s nothing to review</h2>
      <p>${[warnings > 0
        ? `${plural(warnings, 'shot')} changed, but not enough to fail.`
        : `${plural(passed, 'shot')} compared and no visible change.`, designNote(design), outcome].filter(Boolean).join(' ')}</p>
      ${changed ? `<a class="btn" href="#${changed.id}">Look at the ${warnings > 0 ? 'change' : 'difference'}${(warnings || design.differ) === 1 ? '' : 's'}</a>` : ''}</section>`;
}

function renderGroup(group: Group, result: RunResult): string {
  const open = group.reviewable || result.diffs.length === group.count || result.baselineUpdate;
  const link = (shot: Shot, text: string, rest: string): string =>
    `<a class="shot-link" href="#${shot.id}">${text}${rest}<span class="mark"></span></a>`;
  return `<details class="group"${open ? ' open' : ''} data-status="${group.status}">
        <summary>${statusIcon(group.status)} ${group.title} (${group.count})</summary>
        <div class="group-body">
          ${group.routes.map((route) => `<div class="rail-shots${group.status === 'pass' ? ' is-compact' : ''}" role="group" aria-label="${escapeHtml(route.path)}" data-route="${escapeHtml(route.path)}">
            <p class="rail-route">${breakable(route.path)}</p>
            <div>${route.shots.map((shot) => {
              const name = escapeHtml(captureName(shot.diff, result));
              return group.status === 'pass'
                ? link(shot, name.replace(' px', ''), '')
                : link(shot, name, `<span class="num">${escapeHtml(shotSummary(shot.diff, result))}</span>`);
            }).join('')}</div>
          </div>`).join('\n          ')}
        </div>
      </details>`;
}

function renderCheckLinks(checks: readonly CheckPage[]): string {
  return `<details class="group" open>
        <summary>Other checks (${checks.length})</summary>
        <div class="group-body">${checks
          .map((check) => `<a class="shot-link check-link" href="#${check.id}">${check.title}<span class="num">${check.count > 0 ? check.count : 'match'}</span><span class="mark"></span></a>`)
          .join('')}</div>
      </details>`;
}

/** Hidden until the script fills it in. Without the script there is nothing to record. */
function renderDock(): string {
  return `<div class="foot"><p class="undo js-only" id="undo" hidden><span></span><button type="button" class="text-btn" data-action="undo">Undo</button></p>
    <section class="dock" id="dock" aria-label="Your decision">
      <p class="dock-q" id="dock-q"></p>
      <div class="dock-actions">
        <button type="button" class="btn" data-decide="accept" aria-pressed="false">Yes, keep it</button>
        <button type="button" class="btn" data-decide="bug" aria-pressed="false">No, it’s a bug</button>
        <button type="button" class="btn" data-decide="noise" aria-pressed="false">It changes every run</button>
      </div>
      <label class="dock-same" hidden><input type="checkbox" id="dock-same"><span> <span class="sr-only">with this change</span></span></label>
      <div class="dock-pos push">
        <button type="button" class="tool" data-go="-1" aria-label="Previous shot">‹</button>
        <span id="dock-pos"></span>
        <button type="button" class="tool" data-go="1" aria-label="Next shot">›</button>
      </div>
    </section></div>`;
}

function renderNotices(result: RunResult, errors: readonly Error[]): string {
  const notices: string[] = [];
  if (errors.length > 0) {
    notices.push(`<details class="notice notice-fail error-banner">
  <summary><strong>${plural(errors.length, 'pipeline error')}.</strong> ${escapeHtml(errors[0]!.message)}</summary>
  <ul>${errors
    .map((e) => `<li>${escapeHtml(e.message)}${e.stack ? `<pre class="error-stack">${escapeHtml(e.stack)}</pre>` : ''}</li>`)
    .join('')}</ul>
</details>`);
  }
  if (result.baselineRefusal) {
    notices.push(`<div class="notice notice-fail"><strong>Baselines were not saved.</strong> ${escapeHtml(result.baselineRefusal)}</div>`);
  } else if (result.baselineUpdate) {
    const elsewhere = differsFromCi()
      ? ` CI usually runs Linux, where text looks a little different. <a href="${approveInCiUrl(result)}">Here is how to make them there instead</a>.`
      : '';
    notices.push(`<div class="notice"><strong>These screenshots are now your baselines.</strong> ${arePushedByAction() ? 'The job that made this report also pushes them to origin.' : `They are committed on this machine only. ${beforePush()}To use them in CI, run <code>${escapeHtml(pushCommand())}</code>.${elsewhere}`}</div>`);
  }
  if (result.otherPages) {
    notices.push(`<div class="notice notice-fail"><strong>The app showed another page.</strong> ${escapeHtml(result.otherPages.join(' '))}</div>`);
  }
  const all = cutPages(result);
  const cut = cutPagesNote(result, all.length > 0);
  if (cut) {
    const text = `<strong>Not every page was checked to its end.</strong> ${escapeHtml(cut)}`;
    notices.push(all.length > 0 ? `<details class="notice"><summary>${text}</summary><ul>${all.map((page) => `<li>${escapeHtml(page)}</li>`).join('')}</ul></details>` : `<div class="notice">${text}</div>`);
  }
  if (result.accessibilityFailure) {
    notices.push(`<div class="notice notice-fail"><strong>The accessibility check failed.</strong> ${escapeHtml(result.accessibilityFailure)}</div>`);
  }
  for (const { what, why, pages, hint } of notCheckedGroups(result)) {
    notices.push(`<details class="notice"><summary><strong>${escapeHtml(what)}</strong>, ${escapeHtml(why)}.${hint && ' <code>--all-routes</code> checks every page.'}</summary><ul class="names">${pages
      .map((path) => `<li><code>${escapeHtml(path)}</code></li>`)
      .join('')}</ul></details>`);
  }
  const machine = result.fingerprintCheck?.lines ?? [];
  if (machine.length > 0) {
    const [what, effect] = setupNote(result) ?? ['The baselines came from a different setup.', 'Small differences can come from that, not from your code.'];
    notices.push(`<details class="notice"><summary><strong>${what}</strong> ${effect}</summary><ul>${machine
      .map((line) => `<li><code>${escapeHtml(line)}</code></li>`)
      .join('')}</ul></details>`);
  }
  return notices.length > 0 ? `<section class="notices" aria-label="About this run">${notices.join('\n')}</section>` : '';
}

function renderTiming(result: RunResult): string {
  const t = result.timing;
  return `<p class="timing">Completed in ${formatSeconds(t.total)}. Discovery ${formatSeconds(t.discovery)}, Render ${formatSeconds(t.render)}, Compare ${formatSeconds(t.compare)}${t.ai > 0 ? `, AI ${formatSeconds(t.ai)}` : ''}.</p>`;
}

/** Stable for the same pictures, so decisions survive a reload but never carry over to a picture nobody looked at. */
function runId(result: RunResult): string {
  const facts = result.diffs.map((d) => [
    d.route.path, d.viewport, d.browser, d.mode, d.status, d.diffPercentage,
    ...[d.baselineImage, d.currentImage].map((picture) => picture ? createHash('sha256').update(picture).digest('hex') : '')]);
  return createHash('sha256').update(JSON.stringify([result.config.baseUrl, facts])).digest('hex').slice(0, 12);
}
