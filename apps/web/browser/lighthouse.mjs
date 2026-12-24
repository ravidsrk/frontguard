/**
 * Runs Lighthouse on the built site's key pages, as a phone on a slow network:
 *
 *   npm run test:lighthouse --workspace=apps/web
 *
 * Every category has to reach 90, with the largest content within 2.5 s and a layout shift below 0.1.
 * A busy machine only ever makes the speed score worse, so a page gets up to three tries.
 */
import { chromium } from 'playwright';
import lighthouse from 'lighthouse';
import { withSite } from './site.mjs';

const KEY_PAGES = ['/', '/docs/quick-start', '/docs/cli/configuration', '/pricing', '/comparisons', '/sample-report/index.html'];
/** Name paths after `--` to measure only those. */
const PAGES = process.argv.length > 2 ? process.argv.slice(2) : KEY_PAGES;
const DEBUG_PORT = 9333;

async function measure(url) {
  const { lhr } = await lighthouse(url, { port: DEBUG_PORT, logLevel: 'error', output: 'json' });
  const scores = Object.fromEntries(Object.values(lhr.categories).map((c) => [c.id, Math.round((c.score ?? 0) * 100)]));
  // The sample report asks search engines not to list it, on purpose.
  if (url.includes('/sample-report/')) delete scores.seo;
  const lcp = lhr.audits['largest-contentful-paint'].numericValue;
  const cls = lhr.audits['cumulative-layout-shift'].numericValue;
  const lost = Object.values(lhr.categories).filter((c) => c.id in scores).flatMap((c) => c.auditRefs)
    .filter(({ id, weight }) => weight > 0 && (lhr.audits[id].score ?? 1) < 0.9).map(({ id }) => id);
  return { scores, lcp, cls, lost, ok: Object.values(scores).every((s) => s >= 90) && lcp < 2500 && cls < 0.1 };
}

const browser = await chromium.launch({ args: [`--remote-debugging-port=${DEBUG_PORT}`] });
try {
  await withSite(4320, async (base) => {
    for (const path of PAGES) {
      let best;
      for (let tries = 0; tries < 3 && !best?.ok; tries++) {
        const result = await measure(base + path);
        if (!best || result.ok || result.scores.performance > best.scores.performance) best = result;
      }
      const scores = Object.entries(best.scores).map(([id, score]) => `${id} ${score}`).join(', ');
      console.log(`${best.ok ? 'ok  ' : 'FAIL'} ${path}: ${scores}, LCP ${(best.lcp / 1000).toFixed(1)} s, CLS ${best.cls.toFixed(3)}${best.lost.length ? ` (lost on ${best.lost.join(', ')})` : ''}`);
      if (!best.ok) process.exitCode = 1;
    }
  });
} finally {
  await browser.close();
}
