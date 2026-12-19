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
import type { Reporter, PipelineStage, RunResult } from '../core/types.js';
import { redact } from '../utils/redact.js';

// Strip ANSI CSI/OSC/DCS/ESC sequences and C0/C1 control chars (preserving \n and \t).
const TERMINAL_ESCAPE_RE =
  /\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[PX^_][\s\S]*?\u001b\\|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** Strips terminal escape sequences and redacts secrets from untrusted console strings. */
export function sanitizeConsoleText(text: string): string {
  return redact(text).replace(TERMINAL_ESCAPE_RE, '');
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const STAGE_LABELS: Record<PipelineStage, string> = {
  init: '⚙  Loading config',
  discover: '🔍 Discovering routes',
  filter: '📊 Filtering',
  render: '🖥  Rendering',
  compare: '🔍 Comparing',
  analyze: '🤖 Analyzing',
  fix: '🔧 Generating fixes',
  report: '📄 Reporting',
};

const STATUS_ICONS: Record<string, string> = {
  pass: chalk.green('✓'),
  changed: chalk.yellow('⚠'),
  regression: chalk.red('✘'),
  new: chalk.blue('★'),
  error: chalk.red('✘'),
  flaky: chalk.yellow('~'),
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

  onStageStart(stage: PipelineStage, detail?: string): void {
    this.currentStage = stage;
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
    const bar = progressBar(current, total);
    const detailSuffix = detail ? ` ${chalk.dim(sanitizeConsoleText(detail))}` : '';
    this.spinner.text = `${label} ${bar}${detailSuffix}`;
  }

  onStageComplete(stage: PipelineStage, detail?: string): void {
    if (this.spinner) {
      const label = STAGE_LABELS[stage] ?? stage;
      const text = detail ? `${label} ${chalk.dim(`— ${sanitizeConsoleText(detail)}`)}` : label;
      this.spinner.succeed(text);
      this.spinner = null;
    }
    this.currentStage = null;
  }

  onError(error: Error): void {
    const safeMsg = sanitizeConsoleText(error.message);
    if (this.spinner) {
      this.spinner.fail(chalk.red(safeMsg));
      this.spinner = null;
    } else {
      console.error(chalk.red(`\n  ✘ ${safeMsg}`));
    }
  }

  onComplete(result: RunResult): void {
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
        console.log(chalk.green.bold('  ✅ All pages match baselines'));
        console.log('');
      } else {
        this.printRegressions(result);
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
  }

  // -------------------------------------------------------------------------
  // Judge Mode Verdicts
  // -------------------------------------------------------------------------

  private printJudgements(result: RunResult): void {
    const judgements = result.judgements;
    if (!judgements || judgements.length === 0) return;

    console.log(chalk.bold('  🧪 JUDGE VERDICTS'));
    console.log('');
    for (const j of judgements) {
      const statusLabel = j.error
        ? chalk.red('✘ ERROR')
        : j.pass
          ? chalk.green('✓ PASS')
          : chalk.red('✘ FAIL');
      const score = `${Math.round(j.confidence * 100)}%`;
      console.log(
        `    ${statusLabel}  ${chalk.bold(sanitizeConsoleText(j.route.path))} @ ${j.viewport}px [${sanitizeConsoleText(j.browser)}]  ${chalk.dim(`(confidence: ${score})`)}`,
      );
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
    if (!a11y || a11y.length === 0) return;
    const withViolations = a11y.filter((r) => r.violations.length > 0);
    if (withViolations.length === 0) {
      console.log(chalk.green('  ♿ Accessibility: no violations'));
      console.log('');
      return;
    }
    const total = withViolations.reduce((n, r) => n + r.violations.length, 0);
    console.log(chalk.yellow.bold(`  ♿ ACCESSIBILITY (${total} violation${total !== 1 ? 's' : ''})`));
    console.log('');
    for (const r of withViolations) {
      console.log(chalk.yellow(`    ${sanitizeConsoleText(r.route)} @ ${r.viewport}px`));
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
    console.log(chalk.yellow.bold('  ⚡ PERFORMANCE'));
    console.log('');
    for (const p of perf) {
      console.log(chalk.yellow(`    ${sanitizeConsoleText(p.route)} @ ${p.viewport}px`));
      for (const v of p.violations) {
        console.log(
          `      ${chalk.bold(sanitizeConsoleText(v.metric))}: ${formatPerf(v.actual, v.unit)} ` +
            chalk.dim(`(budget ${formatPerf(v.budget, v.unit)})`),
        );
      }
      for (const r of p.regressions ?? []) {
        console.log(
          `      ${chalk.bold(sanitizeConsoleText(r.metric))}: ${formatPerf(r.current, r.unit)} ` +
            chalk.red(`(↑ ${formatDeltaPct(r.deltaPct)} since last run`) +
            chalk.dim(`, was ${formatPerf(r.previous, r.unit)})`),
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
    console.log(chalk.cyan.bold('  🧩 THIRD-PARTY SCRIPTS'));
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
    const routeColWidth = Math.max(30, ...routes.map((r) => r.length + 2));
    const browserColWidth = Math.max(10, ...browsers.map((browser) => browser.length + 2));
    const header = `  ${chalk.bold(padRight('Route', routeColWidth))}${chalk.bold(padRight('Browser', browserColWidth))}${vpHeaders.join(' ')}`;
    console.log(header);
    console.log(chalk.dim(`  ${'─'.repeat(routeColWidth + browserColWidth + viewports.length * 9)}`));

    // Rows
    const modeKeys = [...new Set(result.diffs.map((d) => d.mode ?? ''))];
    for (const route of routes) {
      for (const browser of browsers) {
        for (const mode of modeKeys) {
          if (!result.diffs.some((d) => d.route.path === route && d.browser === browser && (d.mode ?? '') === mode)) continue;
          const cells = viewports.map((vp) => {
            const diff = result.diffs.find(
              (d) => d.route.path === route && d.viewport === vp && d.browser === browser && (d.mode ?? '') === mode,
            );
            if (!diff) return chalk.dim(padCenter('–', 8));
            const icon = STATUS_ICONS[diff.status] ?? chalk.dim('?');
            return padCenter(icon, 8);
          });

          const routeDisplay = mode ? `${route} (${mode})` : route;
          const routeLabel = padRight(sanitizeConsoleText(routeDisplay), routeColWidth);
          const browserLabel = padRight(sanitizeConsoleText(browser), browserColWidth);
          console.log(`  ${routeLabel}${browserLabel}${cells.join(' ')}`);
        }
      }
    }

    console.log('');
  }

  // -------------------------------------------------------------------------
  // Regressions Detail
  // -------------------------------------------------------------------------

  private printDiffTelemetry(diff: RunResult['diffs'][number]): void {
    const metricParts: string[] = [];
    if (diff.ssim !== undefined) {
      metricParts.push(`SSIM ${(diff.ssim * 100).toFixed(1)}%`);
    }
    if (diff.clusters && diff.clusters.length > 0) {
      const largest = diff.clusters[0];
      let clusterDesc = `${diff.clusters.length} cluster${diff.clusters.length !== 1 ? 's' : ''} — largest (${largest.bbox.x}, ${largest.bbox.y}) ${largest.bbox.width}×${largest.bbox.height}px`;
      if (largest.targetSelector) {
        clusterDesc += ` → ${sanitizeConsoleText(largest.targetSelector)}`;
      }
      const simParts: string[] = [];
      if (largest.chromaSSIM !== undefined) {
        simParts.push(`Chroma SSIM ${(largest.chromaSSIM * 100).toFixed(1)}%`);
      }
      if (largest.cwSSIM !== undefined) {
        simParts.push(`CW-SSIM ${(largest.cwSSIM * 100).toFixed(1)}%`);
      }
      if (simParts.length > 0) {
        clusterDesc += ` [${simParts.join(', ')}]`;
      }
      metricParts.push(clusterDesc);
    }
    if (metricParts.length > 0) {
      console.log(chalk.dim(`    Metrics: ${metricParts.join(' · ')}`));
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
      const label = `${sanitizeConsoleText(diff.route.path)} @ ${diff.viewport}px`;
      console.log(chalk.red(`    ${label}`));
      console.log(chalk.dim(`    Diff: ${diff.diffPercentage.toFixed(2)}% pixels changed`));
      if (diff.windowMax !== undefined && diff.windowMax > 64) {
        console.log(chalk.dim(`    16×16 window: ${diff.windowMax} differing pixels (limit 64)`));
      }
      this.printDiffTelemetry(diff);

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
          chalk.cyan(`    🔧 Fix available `) +
            chalk.dim(
              `(${Math.round(fix.confidence * 100)}% confidence, ${sanitizeConsoleText(fix.category)}) `,
            ) +
            badge,
        );
        console.log(chalk.dim(`    ${sanitizeConsoleText(fix.explanation)}`));
        // Indent the patch.
        for (const line of sanitizeConsoleText(fix.patch).split('\n')) {
          console.log(chalk.green(`      ${line}`));
        }
      }

      console.log('');
    }
  }

  // -------------------------------------------------------------------------
  // Warnings Detail
  // -------------------------------------------------------------------------

  private printWarnings(result: RunResult): void {
    const warnings = result.diffs.filter((d) => d.status === 'changed');
    if (warnings.length === 0) return;

    console.log(chalk.yellow.bold(`  ⚠ WARNINGS (${warnings.length})`));
    console.log('');

    for (const diff of warnings) {
      const label = `${sanitizeConsoleText(diff.route.path)} @ ${diff.viewport}px`;
      console.log(chalk.yellow(`    ${label}`));
      console.log(chalk.dim(`    Diff: ${diff.diffPercentage.toFixed(2)}% pixels changed`));
      this.printDiffTelemetry(diff);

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
      console.log(chalk.dim('  Text snapshots match. Pixel status is unchanged.'));
      console.log('');
      return;
    }
    for (const row of notable) {
      console.log(
        `  ${sanitizeConsoleText(row.kind)} ${sanitizeConsoleText(row.status)}: ${sanitizeConsoleText(row.route)} @ ${row.viewport}px [${sanitizeConsoleText(row.browser)}]`,
      );
      if (row.excerpt) console.log(chalk.dim(`  ${sanitizeConsoleText(row.excerpt)}`));
    }
    console.log(chalk.dim('  A text mismatch does not pass or fail the pixel comparison.'));
    console.log('');
  }

  private printHorizontalOverflow(result: RunResult): void {
    const rows = result.horizontalOverflow?.filter((row) => row.flagged) ?? [];
    if (rows.length === 0) return;
    console.log(chalk.bold('  HORIZONTAL OVERFLOW — not a pixel result'));
    for (const row of rows) {
      console.log(
        `  ${sanitizeConsoleText(row.route)} @ ${row.viewport}px [${sanitizeConsoleText(row.browser)}] scroll ${row.scrollWidth} > inner ${row.innerWidth}`,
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
      console.log(
        chalk.blue.bold(
          `  ★ BASELINES UPDATED (${result.summary.newPages}) — accepted and committed locally`,
        ),
      );
      console.log(chalk.dim('  Share them with CI: git push origin frontguard-baselines'));
      console.log('');
      return;
    }

    console.log(
      chalk.blue.bold(
        `  ★ NEW PAGES (${result.summary.newPages}) — current captures were not accepted as baselines`,
      ),
    );
    console.log(chalk.dim('  Review them, then run `frontguard update-baselines --confirm-baselines` to accept them.'));
    console.log('');
  }

  // -------------------------------------------------------------------------
  // Summary
  // -------------------------------------------------------------------------

  private printSummary(result: RunResult): void {
    const { summary, timing, config } = result;

    const parts: string[] = [];

    if (summary.regressions > 0) {
      parts.push(chalk.red(`${summary.regressions} regression${summary.regressions !== 1 ? 's' : ''}`));
    }
    if (summary.warnings > 0) {
      parts.push(chalk.yellow(`${summary.warnings} warning${summary.warnings !== 1 ? 's' : ''}`));
    }
    if (summary.passed > 0) {
      parts.push(chalk.green(`${summary.passed} passed`));
    }
    if (summary.newPages > 0) {
      parts.push(chalk.blue(`${summary.newPages} new`));
    }
    if (summary.errors > 0) {
      parts.push(chalk.red(`${summary.errors} error${summary.errors !== 1 ? 's' : ''}`));
    }

    console.log(`  ${parts.join(chalk.dim(' · '))}`);

    // Report path
    const reportPath = sanitizeConsoleText(`${config.outputDir}/report.html`);
    console.log(chalk.dim(`  Report: ${reportPath}`));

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
}

// ---------------------------------------------------------------------------
// String Helpers
// ---------------------------------------------------------------------------

function padRight(str: string, width: number): string {
  return str.length >= width ? str : str + ' '.repeat(width - str.length);
}

function padCenter(str: string, width: number): string {
  // Strip ANSI for length calculation
  const stripped = str.replace(/\u001b\[[0-9;]*m/g, '');
  const remaining = width - stripped.length;
  if (remaining <= 0) return str;
  const left = Math.floor(remaining / 2);
  const right = remaining - left;
  return ' '.repeat(left) + str + ' '.repeat(right);
}

/** Formats a perf metric value with its unit (ms → s, bytes already KB). */
function formatPerf(value: number, unit: string): string {
  if (unit === 'ms') return `${(value / 1000).toFixed(2)}s`;
  if (unit === 'KB') return `${value.toFixed(0)}KB`;
  if (unit === 'reqs') return `${Math.round(value)} reqs`;
  if (unit === '') return value.toFixed(3);
  return `${value}${unit}`;
}

/** Formats a relative delta fraction as a signed percentage (0.33 → "+33%"). */
function formatDeltaPct(frac: number): string {
  const pct = Math.round(frac * 100);
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}
