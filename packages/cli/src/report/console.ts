/**
 * Console reporter for Frontguard.
 *
 * Renders real-time progress with spinners during the pipeline run,
 * then prints a rich summary table with route statuses, regressions,
 * warnings, and AI analysis.
 *
 * @module report/console
 */

import chalk from 'chalk';
import ora, { type Ora } from 'ora';
import type { DiffResult, Reporter, PipelineStage, RunResult, TextSnapshotReport } from '../core/types.js';
import { setStageShown } from '../utils/logger.js';
import { redact } from '../utils/redact.js';
import { approveInCiUrl, differsFromCi, fromAnotherSystem, isCi, MAKE_THEM_IN_CI, setupNote } from '../utils/approve.js';
import { CLI_COMMAND, displayWidth, formatDeltaPct, formatPerfValue, oneLineError, plural, shortId, signsOf, withoutLogs } from '../utils/text.js';
import { beforePush, pushCommand } from '../storage/baseline-state.js';
import { captureVariant } from './html-shot.js';
import { countPages, cutPagesNote, limitOf, notCheckedNote, sharedError, tally, textSnapshotNote } from './verdict.js';

// Strip ANSI CSI/OSC/DCS/ESC sequences and C0/C1 control chars (preserving \n and \t).
const TERMINAL_ESCAPE_RE =
  /\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[PX^_][\s\S]*?\u001b\\|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** Strips terminal escape sequences and redacts secrets from untrusted console strings. */
export function sanitizeConsoleText(text: string): string {
  return withoutLogs(redact(text)).replace(TERMINAL_ESCAPE_RE, '');
}

/** `/home @ 1440px`, plus the browser, if the run used several, and the mode. */
function shotLabel(
  route: string,
  shot: { viewport: number } & Parameters<typeof captureVariant>[0],
  result: RunResult,
): string {
  const variant = captureVariant(shot, result).join(', ');
  return sanitizeConsoleText(`${route} @ ${shot.viewport}px${variant ? ` (${variant})` : ''}`);
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const STAGE_LABELS: Record<PipelineStage, string> = {
  init: 'Loading config',
  discover: 'Discovering routes',
  filter: 'Filtering',
  render: 'Rendering',
  compare: 'Comparing',
  analyze: 'Analyzing',
  fix: 'Generating fixes',
  report: 'Reporting',
};

/** How many changed areas to name under one shot. The report lists all of them. */
const MAX_AREAS = 3;

/** How long a stage may take before a log without a moving line says how far it is. */
const QUIET_MS = 60_000;

/** Made when they are printed, because only then it is known whether to print colors. */
const STATUS_ICONS: Record<string, () => string> = {
  pass: () => chalk.green('✓'),
  changed: () => chalk.yellow('⚠'),
  regression: () => chalk.red('✘'),
  new: () => chalk.blue('★'),
  error: () => chalk.red('✘'),
  flaky: () => chalk.yellow('~'),
};

// ---------------------------------------------------------------------------
// Progress Bar Helper
// ---------------------------------------------------------------------------

function progressBar(current: number, total: number, width = 20): string {
  const ratio = total > 0 ? Math.min(current / total, 1) : 0;
  const filled = Math.round(ratio * width);
  const empty = width - filled;
  return `[${chalk.green('█'.repeat(filled))}${chalk.gray('░'.repeat(empty))}] ${current}/${total}`;
}

// ---------------------------------------------------------------------------
// Console Reporter
// ---------------------------------------------------------------------------

export class ConsoleReporter implements Reporter {
  private spinner: Ora | null = null;
  private currentStage: PipelineStage | null = null;
  private lastLine = 0;

  onStageStart(stage: PipelineStage, detail?: string): void {
    setStageShown(true);
    // Two spinners at once overwrite each other's lines.
    this.spinner?.stop();
    this.currentStage = stage;
    this.lastLine = Date.now();
    const label = STAGE_LABELS[stage] ?? stage;
    const text = detail ? `${label} ${chalk.dim(`— ${sanitizeConsoleText(detail)}`)}` : label;

    this.spinner = ora({
      text,
      color: 'cyan',
      spinner: 'dots',
    }).start();
  }

  onStageProgress(stage: PipelineStage, current: number, total: number, detail?: string): void {
    if (!this.spinner) return;

    const label = STAGE_LABELS[stage] ?? stage;
    // The log of a CI job shows no moving line, and some end a job that is silent for ten minutes.
    if (!process.stderr.isTTY) {
      if (Date.now() - this.lastLine < QUIET_MS || current === total) return;
      this.lastLine = Date.now();
      console.error(`  ${label}: ${current} of ${total}`);
      return;
    }
    const bar = progressBar(current, total);
    const detailSuffix = detail ? ` ${chalk.dim(sanitizeConsoleText(detail))}` : '';
    this.spinner.text = `${label} ${bar}${detailSuffix}`;
  }

  onStageComplete(stage: PipelineStage, detail?: string): void {
    if (this.spinner) {
      const label = STAGE_LABELS[stage] ?? stage;
      const safeDetail = detail && sanitizeConsoleText(detail);
      const isFailed = safeDetail?.startsWith('Failed');
      const text = isFailed ? `${label} — ${safeDetail}` : (safeDetail ?? label);
      // Its own marks keep their color with `--no-color`.
      if (chalk.level === 0) this.spinner.stopAndPersist({ symbol: isFailed ? '✘' : '✓', text });
      else if (isFailed) this.spinner.fail(text);
      else this.spinner.succeed(text);
      this.spinner = null;
    }
    this.currentStage = null;
    setStageShown(false);
  }

  onError(error: Error): void {
    setStageShown(false);
    const safeMsg = sanitizeConsoleText(error.message);
    if (this.spinner) {
      if (chalk.level === 0) this.spinner.stopAndPersist({ symbol: '✘', text: safeMsg });
      else this.spinner.fail(chalk.red(safeMsg));
      this.spinner = null;
    } else {
      console.error(chalk.red(`\n  ✘ ${safeMsg}`));
    }
  }

  onComplete(result: RunResult): void {
    setStageShown(false);
    if (this.spinner) {
      this.spinner.stop();
      this.spinner = null;
    }

    console.log('');

    const hasJudgements = (result.judgements?.length ?? 0) > 0;
    if (result.diffs.length === 0 && !hasJudgements) {
      console.log(chalk.dim('  No routes were tested. Add routes to your config or use --url with --routes.'));
      console.log('');
      return;
    }

    if (result.diffs.length > 0) {
      this.printRouteTable(result);

      const hasRegressions = result.summary.regressions > 0;
      const hasWarnings = result.summary.warnings > 0;
      const hasErrors = result.summary.errors > 0;
      const hasNewPages = result.summary.newPages > 0;

      if (!hasRegressions && !hasWarnings && !hasErrors && !hasNewPages) {
        const left = countPages(result.notChecked ?? []);
        console.log(chalk.green.bold(left > 0 ? `  ✓ Every checked page matches. ${plural(left, 'page')} not checked` : '  ✓ All pages match baselines'));
        console.log('');
      } else {
        this.printRegressions(result);
        this.printErrors(result);
        this.printWarnings(result);
        this.printNewPages(result);
      }
    }

    if (hasJudgements) {
      this.printJudgements(result);
    }

    this.printAccessibility(result);
    this.printTextSnapshots(result);
    this.printHorizontalOverflow(result);
    this.printPerformance(result);
    this.printThirdPartyScripts(result);
    this.printSummary(result);
    this.printNextStep(result);
  }

  // -------------------------------------------------------------------------
  // Judge Mode Verdicts
  // -------------------------------------------------------------------------

  private printJudgements(result: RunResult): void {
    const judgements = result.judgements;
    if (!judgements || judgements.length === 0) return;

    console.log(chalk.bold('  JUDGE VERDICTS'));
    console.log('');
    for (const j of judgements) {
      const shot = `${chalk.bold(sanitizeConsoleText(j.route.path))} @ ${j.viewport}px [${sanitizeConsoleText(j.browser)}${j.mode ? ` ${sanitizeConsoleText(j.mode)}` : ''}]`;
      if (j.skipped) {
        console.log(`    ${chalk.yellow('- SKIPPED')}  ${shot}  ${chalk.dim('(ai.maxCalls reached)')}`);
        continue;
      }
      const statusLabel = j.error
        ? chalk.red('✘ ERROR')
        : j.pass
          ? chalk.green('✓ PASS')
          : chalk.red('✘ FAIL');
      const score = `${Math.round(j.confidence * 100)}%`;
      console.log(
        `    ${statusLabel}  ${shot}  ${chalk.dim(`(confidence: ${score})`)}`,
      );
      if (j.cropped) {
        console.log(chalk.dim(`      Saw only the top ${j.cropped.shownHeight}px of ${j.cropped.pageHeight}px`));
      }
      if (j.error) {
        console.log(chalk.red(`      ${sanitizeConsoleText(j.error)}`));
      } else if (j.issues.length > 0) {
        for (const issue of j.issues) {
          const sevColor =
            issue.severity === 'critical'
              ? chalk.red
              : issue.severity === 'warning'
                ? chalk.yellow
                : chalk.dim;
          console.log(
            `      ${sevColor(`[${sanitizeConsoleText(issue.severity)}]`)} ${sanitizeConsoleText(issue.category)}: ${sanitizeConsoleText(issue.description)}` +
              (issue.suggestion ? chalk.dim(` — ${sanitizeConsoleText(issue.suggestion)}`) : ''),
          );
        }
      }
    }
    console.log('');
  }

  // -------------------------------------------------------------------------
  // Accessibility
  // -------------------------------------------------------------------------

  private printAccessibility(result: RunResult): void {
    const a11y = result.accessibility;
    if (result.accessibilityFailure) {
      console.log(chalk.red.bold(`  ✘ ${sanitizeConsoleText(result.accessibilityFailure)}`));
      console.log('');
    }
    if (!a11y || a11y.length === 0) return;
    const withViolations = a11y.filter((r) => r.violations.length > 0);
    if (withViolations.length === 0) {
      console.log(chalk.green('  ✓ Accessibility: no violations'));
      console.log('');
      return;
    }
    const total = withViolations.reduce((n, r) => n + r.violations.length, 0);
    console.log(chalk.yellow.bold(`  ⚠ ACCESSIBILITY (${total} violation${total !== 1 ? 's' : ''})`));
    console.log('');
    for (const r of withViolations) {
      console.log(chalk.yellow(`    ${sanitizeConsoleText(r.route)} @ ${r.viewport}px${r.mode ? ` (${sanitizeConsoleText(r.mode)})` : ''}`));
      for (const v of r.violations) {
        const impactColor =
          v.impact === 'critical' ? chalk.red :
          v.impact === 'serious' ? chalk.redBright :
          v.impact === 'moderate' ? chalk.yellow : chalk.blue;
        const target = sanitizeConsoleText(v.nodes[0]?.target?.join(', ') ?? '');
        console.log(
          `      ${impactColor(`[${sanitizeConsoleText(v.impact)}]`)} ${chalk.bold(sanitizeConsoleText(v.id))}: ${sanitizeConsoleText(v.help)}` +
            (target ? chalk.dim(` (${target})`) : ''),
        );
      }
      console.log('');
    }
  }

  // -------------------------------------------------------------------------
  // Performance budgets (correlated with visual diffs)
  // -------------------------------------------------------------------------

  private printPerformance(result: RunResult): void {
    const perf = (result.perf ?? []).filter(
      (p) => p.violations.length > 0 || (p.regressions?.length ?? 0) > 0,
    );
    if (perf.length === 0) return;
    console.log(chalk.yellow.bold('  ⚠ PERFORMANCE'));
    console.log('');
    for (const p of perf) {
      console.log(chalk.yellow(`    ${shotLabel(p.route, p, result)}`));
      for (const v of p.violations) {
        console.log(
          `      ${chalk.bold(sanitizeConsoleText(v.metric))}: ${formatPerfValue(v.actual, v.unit)} ` +
            chalk.dim(`(budget ${formatPerfValue(v.budget, v.unit)})`),
        );
      }
      for (const r of p.regressions ?? []) {
        console.log(
          `      ${chalk.bold(sanitizeConsoleText(r.metric))}: ${formatPerfValue(r.current, r.unit)} ` +
            chalk.red(`(↑ ${formatDeltaPct(r.deltaPct)} since last run`) +
            chalk.dim(`, was ${formatPerfValue(r.previous, r.unit)})`),
        );
      }
      console.log('');
    }
  }

  // -------------------------------------------------------------------------
  // Third-party scripts
  // -------------------------------------------------------------------------

  private printThirdPartyScripts(result: RunResult): void {
    const changed = (result.thirdPartyScripts ?? []).filter(
      (t) => t.added.length > 0 || t.removed.length > 0,
    );
    if (changed.length === 0) return;
    console.log(chalk.cyan.bold('  THIRD-PARTY SCRIPTS'));
    console.log('');
    for (const t of changed) {
      console.log(chalk.cyan(`    ${sanitizeConsoleText(t.route)} @ ${t.viewport}px`));
      for (const o of t.added) console.log(`      ${chalk.green('+')} ${sanitizeConsoleText(o)}`);
      for (const o of t.removed) console.log(`      ${chalk.red('-')} ${sanitizeConsoleText(o)}`);
      console.log('');
    }
  }

  // -------------------------------------------------------------------------
  // Route Table
  // -------------------------------------------------------------------------

  private printRouteTable(result: RunResult): void {
    const viewports = [...new Set(result.diffs.map((d) => d.viewport))].sort((a, b) => a - b);
    const routes = [...new Set(result.diffs.map((d) => d.route.path))];
    const browsers = [...new Set(result.diffs.map((d) => d.browser))];

    if (routes.length === 0) {
      console.log(chalk.dim('  No routes tested.'));
      return;
    }

    // Header
    const vpHeaders = viewports.map((vp) => chalk.dim(padCenter(`${vp}px`, 8)));
    // A comparison with the design gets a row of its own.
    const modeOf = ({ mode, design }: DiffResult): string => [mode, design && 'design'].filter(Boolean).join(', ');
    const modeKeys = [...new Set(result.diffs.map(modeOf))];
    // The same browser on every row says nothing.
    const browserColWidth = browsers.length > 1
      ? Math.max(10, ...browsers.map((browser) => browser.length + 2))
      : 0;
    const room = Math.max(11, terminalWidth() - 2 - browserColWidth - viewports.length * 9);
    const label = (route: string, mode: string): string => {
      const suffix = sanitizeConsoleText(mode && ` (${mode})`);
      return shortenMiddle(sanitizeConsoleText(route), Math.max(9, room - 2 - displayWidth(suffix))) + suffix;
    };
    // As wide as the names need, and at least 30 where there is room for it.
    const routeColWidth = Math.max(Math.min(30, room), ...routes.flatMap((route) => modeKeys.map((mode) => displayWidth(label(route, mode)) + 2)));
    const browserHeader = browserColWidth > 0 ? chalk.bold(padRight('Browser', browserColWidth)) : '';
    const header = `  ${chalk.bold(padRight('Route', routeColWidth))}${browserHeader}${vpHeaders.join(' ')}`;
    console.log(header);
    console.log(chalk.dim(`  ${'─'.repeat(routeColWidth + browserColWidth + viewports.length * 9)}`));

    // Rows
    for (const route of routes) {
      for (const browser of browsers) {
        for (const mode of modeKeys) {
          if (!result.diffs.some((d) => d.route.path === route && d.browser === browser && modeOf(d) === mode)) continue;
          const cells = viewports.map((vp) => {
            const diff = result.diffs.find(
              (d) => d.route.path === route && d.viewport === vp && d.browser === browser && modeOf(d) === mode,
            );
            if (!diff) return chalk.dim(padCenter('–', 8));
            const icon = STATUS_ICONS[diff.status]?.() ?? chalk.dim('?');
            return padCenter(icon, 8);
          });

          const routeLabel = padRight(label(route, mode), routeColWidth);
          const browserLabel = browserColWidth > 0 ? padRight(sanitizeConsoleText(browser), browserColWidth) : '';
          console.log(`  ${routeLabel}${browserLabel}${cells.join(' ')}`);
        }
      }
    }

    console.log('');
  }

  // -------------------------------------------------------------------------
  // Regressions Detail
  // -------------------------------------------------------------------------

  /** What changed: how much, against which limit, and where on the page. */
  private printChange(diff: DiffResult, result: RunResult): void {
    const limit = limitOf(diff, result) * 100;
    const limitText = `${Number(limit.toFixed(4))}%`;
    const percent = diff.diffPercentage > 0 && diff.diffPercentage < 0.01
      ? 'less than 0.01'
      : diff.diffPercentage.toFixed(2);
    console.log(diff.design
      ? `    ${percent}% of pixels differ from the design ${chalk.dim(`(tolerance ${limitText})`)}`
      : `    ${percent}% of pixels changed ${chalk.dim(`(limit ${limitText})`)}`);
    if (diff.windowMax !== undefined && diff.diffPercentage <= limit) {
      console.log(
        chalk.dim(`    Within the limit, but packed into one spot: ${diff.windowMax} of 256 pixels in a 16×16 square (limit 64)`),
      );
    }

    if (diff.ssimOverride) {
      console.log(chalk.dim('    Over the limit, but the shapes are the same and no color changed clearly, so it does not fail the run'));
    }

    const clusters = diff.clusters ?? [];
    for (const { bbox, targetSelector } of clusters.slice(0, MAX_AREAS)) {
      const place = `${bbox.width}×${bbox.height}px at (${bbox.x}, ${bbox.y})`;
      console.log(
        targetSelector
          ? `    ${chalk.bold(sanitizeConsoleText(targetSelector))} ${chalk.dim(place)}`
          : `    ${place}`,
      );
    }
    if (clusters.length > MAX_AREAS) {
      const more = clusters.length - MAX_AREAS;
      console.log(chalk.dim(`    and ${more} more area${more === 1 ? '' : 's'}`));
    }

    const largest = clusters[0];
    const score = (name: string, value: number | undefined): string[] =>
      value === undefined ? [] : [`${name} ${(value * 100).toFixed(1)}%`];
    const metrics = [
      ...score('SSIM', diff.ssim),
      ...score('Chroma SSIM', largest?.chromaSSIM),
      ...score('CW-SSIM', largest?.cwSSIM),
    ];
    if (metrics.length > 0) {
      console.log(chalk.dim(`    Similarity: ${metrics.join(' · ')}`));
    }

    if (diff.dimensionNote) {
      console.log(chalk.dim(`    Note: ${sanitizeConsoleText(diff.dimensionNote)}`));
    }

    if (diff.stability && !diff.stability.settled) {
      const motionPct = (diff.stability.unstableRatio * 100).toFixed(2);
      const primaryMotion = diff.stability.motionClusters?.[0];
      const motionCoords = primaryMotion
        ? ` — primary motion at (${primaryMotion.bbox.x}, ${primaryMotion.bbox.y}) ${primaryMotion.bbox.width}×${primaryMotion.bbox.height}px`
        : '';
      console.log(
        chalk.yellow(
          `    ⚠ Unsettled frame: ${motionPct}% motion variance after ${diff.stability.attempts} attempts${motionCoords}`,
        ),
      );
    }
  }

  private printRegressions(result: RunResult): void {
    const regressions = result.diffs.filter((d) => d.status === 'regression');
    if (regressions.length === 0) return;

    console.log(chalk.red.bold(`  ✘ REGRESSIONS (${regressions.length})`));
    console.log('');

    for (const diff of regressions) {
      const label = shotLabel(diff.route.path, diff, result);
      console.log(chalk.red(`    ${label}`));
      this.printChange(diff, result);

      if (diff.aiAnalysis) {
        const ai = diff.aiAnalysis;
        const severityColor =
          ai.severity === 'critical' ? chalk.red :
          ai.severity === 'warning' ? chalk.yellow :
          chalk.blue;

        console.log(
          chalk.dim(`    AI: `) +
            severityColor(`[${sanitizeConsoleText(ai.severity)}]`) +
            ` ${sanitizeConsoleText(ai.explanation)}`,
        );
        if (ai.suggestedFix && !diff.suggestedFix) {
          console.log(chalk.dim(`    Fix: `) + sanitizeConsoleText(ai.suggestedFix));
        }
        console.log(chalk.dim(`    Confidence: ${Math.round(ai.confidence * 100)}%`));
      } else if (diff.aiError) {
        console.log(chalk.yellow(`    AI (advisory): ${sanitizeConsoleText(diff.aiError)}`));
      }

      // Structured AI fix (Task 4.3)
      if (diff.suggestedFix) {
        const fix = diff.suggestedFix;
        const verified = diff.fixVerification?.verified;
        const badge =
          verified === true
            ? chalk.green('✓ verified')
            : verified === false
              ? chalk.yellow('⚠ unverified')
              : chalk.dim('suggested');
        console.log(
          chalk.cyan(`    Fix available `) +
            chalk.dim(
              `(${Math.round(fix.confidence * 100)}% confidence, ${sanitizeConsoleText(fix.category)}) `,
            ) +
            badge,
        );
        if (diff.fixVerification?.error) console.log(chalk.yellow(`    ${sanitizeConsoleText(oneLineError(diff.fixVerification.error))}`));
        console.log(chalk.dim(`    ${sanitizeConsoleText(fix.explanation)}`));
        // Indent the patch.
        for (const line of sanitizeConsoleText(fix.patch).split('\n')) {
          console.log(chalk.green(`      ${line}`));
        }
        if (fix.patternId) {
          const id = shortId(sanitizeConsoleText(fix.patternId));
          console.log(chalk.dim(`    Good or bad? ${CLI_COMMAND} accept-fix ${id}, or reject-fix ${id}`));
        }
      }

      console.log('');
    }
  }

  // -------------------------------------------------------------------------
  // Errors Detail
  // -------------------------------------------------------------------------

  private printErrors(result: RunResult): void {
    const errors = result.diffs.filter((d) => d.status === 'error');
    if (errors.length === 0) return;

    console.log(chalk.red.bold(`  ✘ ERRORS (${errors.length}) — these shots could not be compared`));
    console.log('');
    const shared = errors.length > 1 ? sharedError(result) : undefined;
    if (shared) {
      for (const line of shared.split('\n')) console.log(`    ${sanitizeConsoleText(line.trim())}`);
      console.log('');
      return;
    }
    for (const diff of errors) {
      console.log(chalk.red(`    ${shotLabel(diff.route.path, diff, result)}`));
      console.log(`    ${sanitizeConsoleText(oneLineError(diff.error ?? 'No reason was recorded.'))}`);
      console.log('');
    }
  }

  // -------------------------------------------------------------------------
  // Warnings Detail
  // -------------------------------------------------------------------------

  private printWarnings(result: RunResult): void {
    const changed = result.diffs.filter((d) => d.status === 'changed');
    this.printChanged('WARNINGS', changed.filter((d) => !d.design), result);
    this.printChanged('DIFFERENT FROM THE DESIGN', changed.filter((d) => d.design), result);
  }

  private printChanged(title: string, warnings: readonly DiffResult[], result: RunResult): void {
    if (warnings.length === 0) return;

    console.log(chalk.yellow.bold(`  ⚠ ${title} (${warnings.length})`));
    console.log('');

    for (const diff of warnings) {
      const label = shotLabel(diff.route.path, diff, result);
      console.log(chalk.yellow(`    ${label}`));
      this.printChange(diff, result);

      if (diff.aiAnalysis) {
        console.log(chalk.dim(`    AI: `) + sanitizeConsoleText(diff.aiAnalysis.explanation));
      } else if (diff.aiError) {
        console.log(chalk.yellow(`    AI (advisory): ${sanitizeConsoleText(diff.aiError)}`));
      }

      console.log('');
    }
  }

  private printTextSnapshots(result: RunResult): void {
    const rows = result.textSnapshots;
    if (!rows || rows.length === 0) return;
    const notable = rows.filter((row) => row.status !== 'match');
    console.log(chalk.bold('  TEXT SNAPSHOTS — not a pixel result'));
    if (notable.length === 0) {
      console.log(chalk.dim(result.baselineUpdate ? '  The saved text snapshots did not change.' : '  Text snapshots match. Pixel status is unchanged.'));
      console.log('');
      return;
    }
    for (const row of notable) {
      console.log(
        `  ${textSnapshotNote(row)}: ${sanitizeConsoleText(row.route)} @ ${row.viewport}px [${sanitizeConsoleText([row.browser, row.mode].filter(Boolean).join(' '))}]`,
      );
      if (row.excerpt) console.log(chalk.dim(`  ${sanitizeConsoleText(row.excerpt)}`));
    }
    if (!result.baselineUpdate) {
      console.log(chalk.dim('  A text mismatch does not pass or fail the pixel comparison.'));
      const changed = notable.filter((row) => row.status !== 'error');
      const inReview = (row: TextSnapshotReport): boolean =>
        result.diffs.some(({ route, status }) => route.path === row.route && (status === 'regression' || status === 'new'));
      const ways = [
        ...(changed.some(inReview) ? [`accept their pages with \`${CLI_COMMAND} review --confirm-baselines\``] : []),
        ...(changed.some((row) => !inReview(row)) ? [`run \`${CLI_COMMAND} update-baselines --confirm-baselines\` for pages whose picture is within the limit`] : []),
      ];
      // Nothing can be saved while the accessibility check fails.
      if (ways.length > 0 && !isCi() && !result.accessibilityFailure) console.log(chalk.dim(`  To save the texts, ${ways.join(', and ')}.`));
    }
    console.log('');
  }

  private printHorizontalOverflow(result: RunResult): void {
    const rows = result.horizontalOverflow?.filter((row) => row.flagged) ?? [];
    if (rows.length === 0) return;
    console.log(chalk.bold('  HORIZONTAL OVERFLOW — not a pixel result'));
    for (const row of rows) {
      console.log(
        `  ${sanitizeConsoleText(row.route)} @ ${row.viewport}px [${sanitizeConsoleText([row.browser, row.mode].filter(Boolean).join(' '))}] scroll ${row.scrollWidth} > inner ${row.innerWidth}`,
      );
      for (const el of row.elements) {
        console.log(`    ${sanitizeConsoleText(el.selector)} ${el.overflowPx}px`);
      }
    }
    console.log(chalk.dim('  This does not change the exit code.'));
    console.log('');
  }

  private printNewPages(result: RunResult): void {
    if (result.baselineRefusal) {
      console.log(chalk.red.bold('  ✘ BASELINES NOT WRITTEN'));
      console.log(chalk.red(`  ${sanitizeConsoleText(result.baselineRefusal)}`));
      console.log('');
      return;
    }

    if (result.summary.newPages === 0) return;

    if (result.baselineUpdate) {
      const { saved, replaced } = result.savedBaselines ?? { saved: result.summary.newPages, replaced: 0 };
      const written = saved + replaced;
      const texts = newTexts(result);
      console.log(chalk.blue.bold(
        written > 0
          ? `  ★ BASELINES UPDATED (${written})${texts > 0 ? ` with ${plural(texts, 'text snapshot')}` : ''} — accepted and committed locally`
          : texts > 0
            ? `  ★ TEXT SNAPSHOTS UPDATED (${texts}) — accepted and committed locally. The pictures did not change`
            : '  ✓ BASELINES UNCHANGED — nothing new to save',
      ));
      console.log('');
      return;
    }

    console.log(chalk.blue.bold(`  ★ NEW PAGES (${result.summary.newPages}) — no baseline to compare with yet`));
    console.log('');
    const pages = result.diffs.filter((d) => d.status === 'new');
    for (const path of new Set(pages.map((d) => d.route.path))) {
      const sizes = [...new Set(pages.filter((d) => d.route.path === path).map((d) => `${d.viewport}px`))];
      console.log(`    ${sanitizeConsoleText(path)} ${chalk.dim(`@ ${sizes.join(', ')}`)}`);
    }
    console.log('');
  }

  // -------------------------------------------------------------------------
  // Summary
  // -------------------------------------------------------------------------

  private printSummary(result: RunResult): void {
    const { summary, timing, config } = result;
    const { passed, warnings, design } = tally(result);

    const parts: string[] = [];

    if (summary.regressions > 0) {
      parts.push(chalk.red(`${summary.regressions} regression${summary.regressions !== 1 ? 's' : ''}`));
    }
    if (warnings > 0) {
      parts.push(chalk.yellow(`${warnings} warning${warnings !== 1 ? 's' : ''}`));
    }
    if (passed > 0) {
      parts.push(chalk.green(`${passed} passed`));
    }
    if (design.total > 0) {
      parts.push(design.differ > 0
        ? chalk.yellow(`${design.differ} of ${plural(design.total, 'design')} ${design.differ === 1 ? 'differs' : 'differ'}`)
        : chalk.green(`${plural(design.total, 'design')} ${design.total === 1 ? 'matches' : 'match'}`));
    }
    if (result.savedBaselines) {
      const { saved, replaced, unchanged } = result.savedBaselines;
      if (saved > 0) parts.push(chalk.blue(`${saved} saved`));
      if (replaced > 0) parts.push(chalk.blue(`${replaced} replaced`));
      if (unchanged > 0) parts.push(`${unchanged} unchanged`);
      if (newTexts(result) > 0) parts.push(chalk.blue(`${plural(newTexts(result), 'text snapshot')} saved`));
    } else if (summary.newPages > 0) {
      parts.push(chalk.blue(`${summary.newPages} new`));
    }
    if (summary.errors > 0) {
      parts.push(chalk.red(`${summary.errors} error${summary.errors !== 1 ? 's' : ''}`));
    }

    console.log(`  ${parts.join(chalk.dim(' · '))}`);

    const left = notCheckedNote(result);
    for (const line of left ? left.split('\n') : []) console.log(chalk.yellow(`  ${sanitizeConsoleText(line)}`));

    const cut = cutPagesNote(result);
    if (cut) console.log(chalk.yellow(`  ${sanitizeConsoleText(cut)}`));

    // The judge writes no report, and one of an earlier run says something else.
    if (!result.judgements) console.log(`  Report: ${sanitizeConsoleText(`${config.outputDir}/report.html`)}`);

    // Timing
    const totalSec = (timing.total / 1000).toFixed(1);
    const breakdown = [
      timing.discovery > 0 ? `discover ${(timing.discovery / 1000).toFixed(1)}s` : null,
      timing.render > 0 ? `render ${(timing.render / 1000).toFixed(1)}s` : null,
      timing.compare > 0 ? `compare ${(timing.compare / 1000).toFixed(1)}s` : null,
      timing.ai > 0 ? `AI ${(timing.ai / 1000).toFixed(1)}s` : null,
    ].filter(Boolean).join(', ');

    console.log(chalk.dim(`  Done in ${totalSec}s${breakdown ? ` (${breakdown})` : ''}`));
    console.log('');
  }

  /** The last thing on screen is what to do now. A run that passed needs nothing. */
  private printNextStep(result: RunResult): void {
    if (result.baselineRefusal) return;
    if (result.baselineUpdate) {
      const { saved, replaced } = result.savedBaselines ?? { saved: 1, replaced: 0 };
      const first = beforePush();
      if (first) console.log(`  ${first.trimEnd()}`);
      console.log(saved + replaced + newTexts(result) > 0
        ? '  Next: open the report and check the screenshots, then share them with CI:'
        : '  If you have not shared them with CI yet:');
      console.log(`    ${chalk.cyan(pushCommand())}`);
      if (differsFromCi()) {
        console.log(`  ${MAKE_THEM_IN_CI}:`);
        console.log(`    ${chalk.cyan(approveInCiUrl())}`);
      }
      console.log('');
      return;
    }
    if (result.summary.regressions + result.summary.newPages === 0 || result.diffs.length === 0) return;

    // This machine can only save a baseline that fits the others if it has the same system.
    const inCi = isCi() || fromAnotherSystem(result);
    const note = result.summary.regressions > 0 ? setupNote(result) : undefined;
    if (note) console.log(`  ${note.join(' ')}\n`);
    console.log(`  Next: ${isCi() ? 'download' : 'open'} the report to compare each one.`);
    console.log(`  If a change is right, ${inCi ? 'here is how to save it as the baseline in CI' : 'save it as the baseline'}:`);
    console.log(`    ${chalk.cyan(inCi ? approveInCiUrl(result) : `${CLI_COMMAND} review --confirm-baselines`)}`);
    console.log('');
  }
}

// ---------------------------------------------------------------------------
// String Helpers
// ---------------------------------------------------------------------------

/** Text snapshots that an update wrote. */
function newTexts({ savedTexts }: RunResult): number {
  return savedTexts ? savedTexts.saved + savedTexts.replaced : 0;
}

/** How wide a row of the table can be. A log in CI has no width of its own. */
function terminalWidth(): number {
  return (process.stdout.isTTY && process.stdout.columns) || 120;
}

/** Both ends of a long address tell pages apart, so the middle goes. */
function shortenMiddle(text: string, width: number): string {
  if (displayWidth(text) <= width) return text;
  const end = Math.floor((width - 1) / 2);
  const upTo = (signs: ReturnType<typeof signsOf>, room: number): string[] => {
    let used = 0;
    return signs.slice(0, signs.findIndex((sign) => (used += sign.width) > room)).map(({ sign }) => sign);
  };
  const signs = signsOf(text);
  return `${upTo(signs, width - 1 - end).join('')}…${upTo([...signs].reverse(), end).reverse().join('')}`;
}

function padRight(str: string, width: number): string {
  return str + ' '.repeat(Math.max(0, width - displayWidth(str)));
}

function padCenter(str: string, width: number): string {
  // Strip ANSI for length calculation
  const stripped = str.replace(/\u001b\[[0-9;]*m/g, '');
  const remaining = width - displayWidth(stripped);
  if (remaining <= 0) return str;
  const left = Math.floor(remaining / 2);
  const right = remaining - left;
  return ' '.repeat(left) + str + ' '.repeat(right);
}
