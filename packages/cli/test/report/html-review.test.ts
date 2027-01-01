/**
 * Drives the HTML report in Chromium: moving between shots, comparing, deciding,
 * and the commands it builds from those decisions.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxeBuilder } from '@axe-core/playwright';
import { PNG } from 'pngjs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { HTMLReporter } from '../../src/report/html.js';
import type { DiffResult, FrontguardConfig, RunResult } from '../../src/core/types.js';
import { createTempDir, createTestPng } from '../fixtures/helpers.js';

const png = createTestPng(300, 1600, 240, 240, 240);

function shot(path: string, viewport: number, overrides: Partial<DiffResult> = {}): DiffResult {
  return {
    route: { path },
    viewport,
    browser: 'chromium',
    status: 'regression',
    diffPercentage: 5,
    baselineImage: png,
    currentImage: png,
    diffImage: png,
    clusters: [
      { id: 1, bbox: { x: 30, y: 1400, width: 120, height: 40 }, rawDiffPixels: 4800, area: 4800, density: 1, centroid: { x: 90, y: 1420 }, targetSelector: 'button.pay' },
      { id: 2, bbox: { x: 10, y: 100, width: 40, height: 40 }, rawDiffPixels: 1600, area: 1600, density: 1, centroid: { x: 30, y: 120 } },
    ],
    ...overrides,
  };
}

const newPage = (path: string, viewport: number): DiffResult =>
  shot(path, viewport, { status: 'new', diffPercentage: 0, baselineImage: undefined, diffImage: undefined, clusters: undefined });

const passed = (path: string): DiffResult =>
  shot(path, 390, { status: 'pass', diffPercentage: 0, baselineImage: undefined, currentImage: undefined, diffImage: undefined, clusters: undefined });

const system = process.platform;

describe('HTML report in a browser', () => {
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  const cleanups: Array<() => void> = [];
  const errors: string[] = [];

  beforeAll(async () => {
    browser = await chromium.launch();
  }, 30_000);

  beforeEach(() => {
    // The next steps differ in CI and on a Mac, and these tests run there too.
    vi.stubEnv('CI', '');
    vi.stubEnv('GITHUB_ACTIONS', '');
    Object.defineProperty(process, 'platform', { value: 'linux' });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    Object.defineProperty(process, 'platform', { value: system });
    await context?.close();
    for (const cleanup of cleanups.splice(0)) cleanup();
    expect(errors.splice(0)).toEqual([]);
  });

  afterAll(async () => {
    await browser?.close();
  });

  async function open(diffs: DiffResult[], width = 1280, height = 800, extra: Partial<RunResult> = {}, phone = {}, broken: Error[] = []): Promise<void> {
    const { dir, cleanup } = createTempDir();
    cleanups.push(cleanup);
    const count = (status: string): number => diffs.filter((d) => d.status === status).length;
    const result = {
      summary: { total: diffs.length, passed: count('pass'), regressions: count('regression'), warnings: count('changed'), newPages: count('new'), errors: count('error') },
      diffs,
      timing: { discovery: 1, render: 1, compare: 1, ai: 0, total: 3 },
      config: { baseUrl: 'http://localhost:3000', threshold: 0.01, outputDir: dir } as FrontguardConfig,
      ...extra,
    } as RunResult;
    const reporter = new HTMLReporter();
    for (const error of broken) reporter.onError(error);
    await reporter.writeReport(result, dir);
    context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce', ...phone });
    page = await context.newPage();
    page.on('pageerror', (error) => errors.push(String(error)));
    page.on('request', (request) => {
      if (!request.url().startsWith('file:') && !request.url().startsWith('data:')) errors.push(`loaded ${request.url()}`);
    });
    await page.goto(pathToFileURL(join(dir, 'report.html')).href);
    // The first jump to a change waits for the pictures.
    if (await page.locator('.shot.is-active .pane-current .area').count()) {
      await page.locator('.shot.is-active .area.is-current').first().waitFor({ state: 'attached' });
    }
  }

  const active = (): Promise<string | null> => page.locator('.shot.is-active').getAttribute('data-label');
  const nextSteps = (): Promise<string[]> => page.locator('#next-steps .cmd pre').allTextContents();

  it('calls the left picture of a design a design, and asks for no decision about it', async () => {
    await open([shot('/', 390), shot('/', 390, { status: 'changed', design: { tolerance: 0.05 }, clusters: undefined })]);
    expect(await page.locator('#progress').textContent()).toContain('1');
    await page.locator('.rail .shot-link', { hasText: '390 px, design' }).evaluate((link: HTMLElement) => link.click());
    const active = page.locator('.shot.is-active');
    expect(await active.locator('.pane-baseline figcaption').textContent()).toBe('Design');
    const flip = active.locator('.flip-btn');
    await active.locator('[data-view-mode="flip"].view-mode-btn').click();
    expect(await flip.textContent()).toBe('Show design');
    await flip.click();
    expect(await flip.textContent()).toBe('Show current');
    expect(await page.locator('#live').textContent()).toBe('Design');
    expect(await page.locator('#dock.is-open').count()).toBe(0);
  });

  it('opens on the first change and scrolls it into view', async () => {
    await open([passed('/'), shot('/checkout', 390)]);
    expect(await active()).toBe('/checkout at 390 px');
    expect(await page.locator('.shot:visible').count()).toBe(1);
    const area = page.locator('.shot.is-active .pane-current .area').first();
    const top = await area.evaluate((el) => el.getBoundingClientRect().top);
    expect(top).toBeGreaterThan(0);
    expect(top).toBeLessThan(800);

    await page.keyboard.press('n');
    expect(await page.locator('.shot.is-active .jump span').textContent()).toBe('Change 2 of 2');
  });

  it('says which pages were cut and why the accessibility check failed', async () => {
    await open([shot('/long', 390, { truncatedHeight: 9000 })], 1280, 800, {
      config: { baseUrl: 'http://localhost:3000', threshold: 0.01, maxHeight: 5000 } as FrontguardConfig,
      accessibilityFailure: '2 violations: <b>color-contrast</b>',
    });
    const notices = page.getByRole('region', { name: 'About this run' });
    expect(await notices.innerText()).toContain('/long at 390px (9000 px tall)');
    expect(await notices.innerText()).toContain('2 violations: <b>color-contrast</b>');
  });

  it('rests the seam on the change and follows the pointer', async () => {
    await open([shot('/checkout', 390)]);
    await page.keyboard.press('2');
    const seam = (): Promise<number> => page.locator('.shot.is-active .stage').evaluate((el) => parseFloat(getComputedStyle(el).getPropertyValue('--seam')));
    expect(await seam()).toBeCloseTo(30, 1); // The change spans 10% to 50% of the width.

    const frame = (await page.locator('.shot.is-active .pane-current .frame').boundingBox())!;
    const y = 400;
    await page.mouse.move(frame.x + frame.width * 0.5, y);
    await page.mouse.down();
    await page.mouse.move(frame.x + frame.width * 0.8, y);
    await page.mouse.up();
    expect(await seam()).toBeCloseTo(80, 0);
    expect(Number(await page.locator('.shot.is-active .swipe-slider').inputValue())).toBeCloseTo(80, 0);
  });

  /** Two named changes, so that the report can tell when it is the same change. */
  const named = (path: string, viewport: number, selector = 'nav.top'): DiffResult => {
    const base = shot(path, viewport);
    return { ...base, clusters: base.clusters!.map((c) => ({ ...c, targetSelector: selector })) };
  };

  it('gives one answer to the same change on other shots, and takes it back as one', async () => {
    await open([named('/', 390), named('/', 1280), named('/about', 390), named('/pay', 390, 'button.pay'), shot('/odd', 390)]);
    const progress = page.locator('#progress span');
    expect(await page.locator('.dock-same').textContent()).toBe('Same answer for 2 more with this change');
    await page.locator('#dock-same').check();
    // The letters keep working while the checkbox has the focus.
    await page.keyboard.press('a');
    expect(await progress.textContent()).toBe('3 of 5 decided');
    expect(await page.locator('#undo span').textContent()).toBe('Keep: 3 shots');
    expect(await active()).toBe('/pay at 390 px');
    expect(await page.locator('.dock-same').isVisible()).toBe(false);

    await page.keyboard.press('u');
    expect(await progress.textContent()).toBe('0 of 5 decided');
    expect(await active()).toBe('/ at 390 px');
    expect(await page.locator('#undo').isVisible()).toBe(false);
    // A change without a name is never taken for another one.
    await page.goto(`${page.url().split('#')[0]}#${await page.locator('.shot[data-route="/odd"]').getAttribute('id')}`);
    expect(await page.locator('.dock-same').isVisible()).toBe(false);
  });

  it.each([390, 640])('flips with a button, by keyboard, in a window of %i px', async (width) => {
    await open([shot('/a', 390)], width, 844);
    await page.locator('[data-view-mode="flip"].view-mode-btn:visible').click();
    const flip = page.locator('.flip-btn:visible');
    await flip.focus();
    expect(await flip.boundingBox()).toMatchObject({ height: expect.toSatisfy((height: number) => height >= 42) });
    if (process.env.FLIP_SHOTS) await page.screenshot({ path: `${process.env.FLIP_SHOTS}/flip-${width}.png` });
    await page.keyboard.press('Enter');
    expect(await flip.textContent()).toBe('Show current');
    expect(await page.locator('.pane-baseline:visible').count()).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });

  it('flips between the two versions in the same place', async () => {
    await open([shot('/checkout', 390)]);
    const versions = (): Promise<string[]> => page.locator('.shot.is-active .pane:visible figcaption').allTextContents();
    await page.keyboard.press('f');
    expect(await versions()).toEqual(['Baseline']);
    const top = await page.locator('.shot.is-active .stage').evaluate((el) => el.scrollTop);
    expect(top).toBeGreaterThan(0);
    await page.keyboard.press('f');
    expect(await versions()).toEqual(['Current']);
    expect(await page.locator('.shot.is-active .stage').evaluate((el) => el.scrollTop)).toBe(top);
    await page.locator('.flip-btn:visible').click();
    expect(await versions()).toEqual(['Baseline']);
    await page.locator('.shot.is-active .pane-baseline .frame').click();
    expect(await versions()).toEqual(['Current']);
  });

  // R-1097
  it('answers one change with a double click or a key that is held', async () => {
    await open(Array.from({ length: 6 }, (_, i) => shot(`/p${i}`, 390)));
    const progress = page.locator('#progress span');
    await page.getByRole('button', { name: 'Yes, keep it' }).dblclick();
    expect(await progress.textContent()).toBe('1 of 6 decided');
    for (let i = 0; i < 4; i++) await page.keyboard.down('a');
    await page.keyboard.up('a');
    expect(await progress.textContent()).toBe('2 of 6 decided');
    await page.getByRole('button', { name: 'Yes, keep it' }).focus();
    for (let i = 0; i < 4; i++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    expect(await progress.textContent()).toBe('3 of 6 decided');
    // R-1117: quick work counts every click.
    const button = (await page.getByRole('button', { name: 'Yes, keep it' }).boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    for (let clickCount = 1; clickCount <= 2; clickCount++) {
      for (const type of ['mousePressed', 'mouseReleased'] as const) await cdp.send('Input.dispatchMouseEvent', { type, x: button.x + 9, y: button.y + 9, button: 'left', clickCount });
      await page.waitForTimeout(450);
    }
    expect(await progress.textContent()).toBe('5 of 6 decided');
    // R-1118
    await page.getByRole('button', { name: 'Undo' }).dblclick();
    expect(await progress.textContent()).toBe('4 of 6 decided');
    await page.getByRole('button', { name: 'Undo' }).focus();
    for (let i = 0; i < 4; i++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    expect(await progress.textContent()).toBe('3 of 6 decided');
    // R-1103: the letter of the dashboard. R-1123: also with Caps Lock.
    await page.keyboard.press('R');
    expect(await page.locator('#undo span').textContent()).toMatch(/^Bug: /);
  });

  it('lists what is still to decide', async () => {
    await open([...Array.from({ length: 9 }, (_, i) => shot(`/p${i}`, 390)), passed('/ok')]);
    await page.getByRole('button', { name: 'Still to decide' }).click();
    expect(await page.locator('.shot-link:visible').count()).toBe(9);
    await page.keyboard.press('x');
    expect(await page.locator('.shot-link:visible').count()).toBe(8);
    for (let i = 0; i < 8; i++) await page.keyboard.press('x');
    expect(await page.locator('#empty-filter-state').textContent()).toBe('You have decided on every shot.');
    await page.getByRole('button', { name: 'All', exact: true }).click();
    expect(await page.locator('.rail-shots[data-route="/p0"]').isVisible()).toBe(true);
  });

  it('lists the keys on ?, and leaves the shot alone while the list is open', async () => {
    await open([shot('/a', 390), shot('/b', 390)]);
    await page.keyboard.press('?');
    expect(await page.locator('#keys').isVisible()).toBe(true);
    expect(await page.locator('#keys dt').first().textContent()).toBe('j k');
    await page.keyboard.press('j');
    expect(await active()).toBe('/a at 390 px');
    await page.keyboard.press('Escape');
    expect(await page.locator('#keys').isVisible()).toBe(false);
    // R-1061: from the start also where the window is low.
    await page.setViewportSize({ width: 640, height: 400 });
    await page.keyboard.press('?');
    expect(await page.locator('#keys').evaluate((el) => el.scrollTop)).toBe(0);
    expect(await page.evaluate(() => document.activeElement!.textContent)).toBe('Keyboard shortcuts');
  });

  it('has no accessibility faults, in light and dark, on a phone and a desktop', async () => {
    for (const width of [390, 1280]) {
      await open([shot('/checkout', 390), newPage('/new', 390), passed('/')], width);
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        const { violations } = await new AxeBuilder({ page }).analyze();
        expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
      }
      await context.close();
    }
  }, 30_000);

  it('turns decisions into commands and remembers them after a reload', async () => {
    await open([
      shot('/checkout', 390),
      shot('/checkout', 1280),
      shot('/', 390),
      newPage('/gift cards/$(touch owned)', 390),
    ]);
    // Keep one size of /checkout and call the other a bug: the whole route must not be accepted.
    await page.keyboard.press('a');
    expect(await active()).toBe('/checkout at 1280 px');
    await page.keyboard.press('x');
    await page.keyboard.press('a');
    await page.keyboard.press('a');

    expect(await page.locator('#next-steps h2').textContent()).toBe('That’s everything reviewed');
    const [accept, oneByOne, push, bug] = await nextSteps();
    // A crawled path can hold shell syntax. It has to arrive quoted.
    expect(accept).toBe(`npx -p @frontguard/cli frontguard review --filter '/,/gift cards/$(touch owned)' --confirm-baselines`);
    expect(oneByOne).toBe('npx -p @frontguard/cli frontguard review --confirm-baselines');
    expect(push).toBe('git push origin frontguard-baselines');
    expect(bug).toContain('- /checkout at 1280 px: button.pay (120×40 px at 30,1400); unnamed area (40×40 px at 10,100)');

    await page.reload();
    expect(await page.locator('#next-steps-link').textContent()).toBe('Next steps');
    expect(await page.locator('#progress span').textContent()).toBe('4 of 4 decided');
    expect(await nextSteps()).toHaveLength(4);
  });

  it('sends a report from CI back there, with the commands for a machine like it', async () => {
    vi.stubEnv('CI', 'true');
    vi.stubEnv('GITHUB_ACTIONS', 'true');
    await open([shot('/checkout', 390), shot('/about', 390)]);
    await page.keyboard.press('a');
    await page.keyboard.press('x');

    const steps = page.locator('#next-steps-body');
    expect(await steps.textContent()).toContain(
      'This report came from CI, so its baselines have to be made there too. Here is how. Fix the bugs first, because it saves every page as it looks then.',
    );
    expect(await steps.getByRole('link', { name: 'Here is how' }).getAttribute('href')).toBe('https://frontguard.dev/docs/guides/github-actions#approve-from-github');
    expect((await nextSteps()).slice(0, 2)).toEqual([
      'git fetch origin +refs/heads/frontguard-baselines:refs/remotes/origin/frontguard-baselines\nnpx -p @frontguard/cli frontguard review --from frontguard-report --filter /checkout --confirm-baselines',
      'git push origin frontguard-baselines',
    ]);
  });

  it.each(['gitlab', undefined])('names the remote that the project has: %s', async (remote) => {
    const home = process.cwd();
    const { dir, cleanup } = createTempDir();
    vi.stubEnv('CI', 'true');
    try {
      execFileSync('git', ['init', '-q', dir]);
      if (remote) execFileSync('git', ['remote', 'add', remote, '/nowhere'], { cwd: dir });
      process.chdir(dir);
      await open([shot('/checkout', 390)]);
    } finally {
      process.chdir(home);
      cleanup();
    }
    await page.keyboard.press('a');
    const [accept, push] = await nextSteps();
    const name = remote ?? 'origin';
    expect(accept).toContain(`git fetch ${name} +refs/heads/frontguard-baselines:refs/remotes/${name}/frontguard-baselines\n`);
    expect(push).toBe(`git push ${name} frontguard-baselines`);
    expect((await page.locator('#next-steps-body').textContent())?.includes('has no remote yet')).toBe(!remote);
  });

  it('gives no command that this machine would refuse', async () => {
    const fingerprintCheck = { fields: ['os'], lines: ['os: baseline linux, current darwin'], missing: false, strictFailure: false };
    await open([shot('/checkout', 390)], 1280, 800, { fingerprintCheck });
    await page.keyboard.press('a');
    const steps = page.locator('#next-steps-body');
    expect(await steps.textContent()).toContain('Your baselines were made on another system, so new ones have to come from there too. Here is how.');
    expect(await steps.getByRole('link', { name: 'Here is how' }).getAttribute('href')).toBe('https://frontguard.dev/docs/ci-cd/index#approve-a-change');
    expect(await nextSteps()).toEqual([]);
  });

  it('offers an ignore rule for what changes on every run, but not for a new page', async () => {
    await open([shot('/', 390), newPage('/new', 390)]);
    await page.getByRole('button', { name: 'It changes every run' }).click();
    expect(await active()).toBe('/new at 390 px');
    expect(await page.locator('#dock-q').textContent()).toBe('Does this page look right?');
    expect(await page.getByRole('button', { name: 'It changes every run' }).count()).toBe(0);

    await page.locator('#next-steps-link').click();
    expect((await nextSteps())[0]).toMatch(/ignore: \[\n {4}\{ selector: "button\.pay", since: '\d{4}-\d\d-\d\d' \},\n {2}\],/);
    expect(await page.locator('#next-steps').textContent()).toContain('1 shot still to review');
  });

  it('asks nothing when nothing changed, and lists an error without a screenshot', async () => {
    await open([passed('/'), passed('/about')]);
    expect(await page.locator('.page.is-active h2').textContent()).toBe('There’s nothing to review');
    expect(await page.locator('#dock').isVisible()).toBe(false);
    await context.close();

    await open([shot('/', 390, { status: 'changed', diffPercentage: 2 }), passed('/about')]);
    expect(await page.locator('.page.is-active p').textContent()).toBe('1 shot changed, but not enough to fail. The run passes.');
    await page.getByRole('link', { name: 'Look at the change' }).click();
    expect(await active()).toBe('/ at 390 px');
    await context.close();

    await open([shot('/', 390), shot('/slow', 390, { status: 'error', diffPercentage: 0, error: 'timeout', baselineImage: undefined, currentImage: undefined, diffImage: undefined, clusters: undefined })]);
    expect(await page.locator('#dock-pos').textContent()).toBe('1 of 1');
    await page.keyboard.press('x');
    expect(await page.locator('#next-steps').textContent()).toContain('1 shot could not be captured');
  });

  it('finds a page by name, and lists everything again once the search is cleared', async () => {
    const others = Array.from({ length: 8 }, (_, i) => passed(`/page-${i}`));
    await open([shot('/checkout', 390), ...others], 1280, 800, {
      thirdPartyScripts: [{ route: '/checkout', viewport: 390, added: ['cdn.example.com'], removed: [], current: ['cdn.example.com'] }],
    });
    const groups = (): Promise<string[]> => page.locator('.rail-list .group:visible > summary').allTextContents();
    const everything = await groups();
    expect(everything).toHaveLength(3);

    await page.keyboard.press('/');
    await page.keyboard.type('page-3');
    expect(await page.locator('.rail-shots:visible').count()).toBe(1);
    await page.locator('#route-search').fill('no such page');
    expect(await page.locator('#empty-filter-state').isVisible()).toBe(true);

    await page.locator('#route-search').fill('');
    expect(await groups()).toEqual(everything);
  });

  it('fits a phone, starts on the picture and keeps the list one tap away', async () => {
    await open([shot('/checkout', 390, { aiError: 'No key' }), passed('/')], 390, 844);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    expect(await page.locator('.shot.is-active').getAttribute('data-view-mode')).toBe('swipe');
    expect(await page.locator('.shot.is-active .stage').isVisible()).toBe(true);
    await page.getByRole('button', { name: 'All shots' }).click();
    expect(await page.getByText('Regressions (1)').isVisible()).toBe(true);
  });

  // R-870
  it('says that a picture is missing, and never shows it as a white page', async () => {
    const paint = `getComputedStyle(document.querySelector('.shot.is-active .pane-current .frame')).backgroundColor`;
    for (const width of [1280, 390]) {
      await open([shot('/checkout', 390)], width, 844);
      expect(await page.locator('.lost-note').count()).toBe(0);
      expect(await page.evaluate(paint)).toBe('rgb(255, 255, 255)');
      await context.route('**/images/**', (route) => route.abort());
      await page.reload();
      const note = page.locator('.shot.is-active .lost-note');
      await expect.poll(() => note.textContent()).toBe('Not loaded: baseline and current. Keep the folder images next to report.html.');
      expect(await page.evaluate(paint)).not.toBe('rgb(255, 255, 255)');
      expect(await page.locator('.shot.is-active .seam').isVisible()).toBe(false);
      expect(await page.locator('.shot.is-active .ring:visible').count()).toBe(0);
      if (process.env.REPORT_SHOTS) await page.screenshot({ path: `${process.env.REPORT_SHOTS}/lost-${width}.png` });
      await context.close();
    }
  });

  // R-893, R-894
  it.each([['baseline', 'current'], ['current', 'baseline']])('says in view that the %s is missing, and shows the %s whole', async (lost, other) => {
    for (const width of [1280, 390]) {
      await open([shot('/checkout', 390)], width, 844);
      await context.route(new RegExp(`images/[^/]*${lost}`), (route) => route.abort());
      await page.reload();
      const active = page.locator('.shot.is-active');
      await active.locator('.lost-note').waitFor();
      await page.waitForTimeout(300);
      for (const mode of ['side-by-side', 'swipe', 'onion']) {
        const button = active.locator(`.view-mode-btn[data-view-mode="${mode}"]`);
        if (await button.isVisible()) await button.click();
        else continue;
        const note = (await active.locator('.lost-note').boundingBox())!;
        expect(await active.locator('.lost-note').textContent()).toContain(`Not loaded: ${lost}.`);
        expect(note.y).toBeGreaterThan(0);
        expect(note.y + note.height).toBeLessThan(844);
        if (process.env.REPORT_SHOTS) await page.screenshot({ path: `${process.env.REPORT_SHOTS}/lost-${lost}-${mode}-${width}.png` });
        const [clip, opacity] = await active.locator(`.pane-${other} img`).evaluate((img) => [getComputedStyle(img.closest('.frame')!).clipPath, getComputedStyle(img).opacity]);
        expect([clip, opacity]).toEqual(['none', '1']);
        expect(await active.locator(`.pane-${lost}`).isVisible()).toBe(mode === 'side-by-side');
      }
      await context.close();
    }
  });

  // R-1169: beside a wide picture the box shrank to less than its text.
  it('keeps the words of a missing picture in their box beside a wide one', async () => {
    await open([shot('/checkout', 1280, { currentImage: createTestPng(1280, 800, 240, 240, 240) })], 910, 844);
    await context.route(/images\/[^/]*baseline/, (route) => route.abort());
    await page.reload();
    await page.locator('.shot.is-active .lost-note').waitFor();
    const lost = page.locator('.shot.is-active .pane-baseline .frame');
    expect(await lost.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  });

  // R-922, R-925
  it('keeps the name of the picture readable, and goes to the change on the picture that is there', async () => {
    for (const lost of ['baseline', 'current']) {
      await open([shot('/checkout', 390)], 390, 500);
      await context.route(new RegExp(`images/[^/]*${lost}`), (route) => route.abort());
      await page.reload();
      const active = page.locator('.shot.is-active');
      await active.locator('.lost-note').waitFor();
      await page.waitForTimeout(300);
      if (lost === 'baseline') {
        const ground = await active.locator('.pane-current figcaption').evaluate((el) => getComputedStyle(el).backgroundColor);
        expect(ground).toBe(await active.locator('.stage').evaluate((el) => getComputedStyle(el).backgroundColor));
      }
      await page.keyboard.press('n');
      await expect.poll(async () => { const box = await active.locator('.ring:visible').boundingBox(); return box !== null && box.y > 0 && box.y + box.height < 500; }, { message: lost }).toBe(true);
      await context.close();
    }
  });

  // R-936
  it.each([[320, 200], [640, 400], [844, 390], [390, 844], [1280, 800]])('starts the next shot at its name at %i x %i', async (width, height) => {
    await open([shot('/one', 390), shot('/two', 390)], width, height);
    const answer = page.getByRole('button', { name: /^Yes, keep it/ });
    await answer.scrollIntoViewIfNeeded();
    await answer.click();
    const inView = async () => { const box = (await page.locator('.shot.is-active h2, .page.is-active h2').first().boundingBox())!; return box.y >= 0 && box.y < height; };
    expect(await page.locator('.shot.is-active h2').textContent()).toContain('/two');
    await page.waitForTimeout(1200);
    expect(await inView()).toBe(true);
    if (process.env.REPORT_SHOTS) await page.screenshot({ path: `${process.env.REPORT_SHOTS}/next-${width}.png` });
    await answer.scrollIntoViewIfNeeded();
    await answer.click();
    expect(await page.locator('.shot.is-active').count()).toBe(0);
    expect(await inView()).toBe(true);
  });

  // R-937
  it('says on paper too which pictures were still loading', async () => {
    await open([shot('/one', 390), shot('/two', 390)]);
    await context.route(/images\/[^/]*current/, () => {});
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.emulateMedia({ media: 'print' });
    const words = await page.locator('.pane-current .frame').evaluateAll((all) => all.map((el) => getComputedStyle(el, '::before').animationName));
    expect(words).toEqual(['none', 'none']);
  });

  // R-924
  it('says only what is missing in the chosen view', async () => {
    await open([shot('/checkout', 390)], 1280, 500);
    await context.route(/images\/[^/]*diff/, (route) => route.abort());
    await page.reload();
    const active = page.locator('.shot.is-active');
    const choose = (mode: string) => active.locator(`.view-mode-btn[data-view-mode="${mode}"]`).click();
    await choose('diff');
    await active.locator('.lost-note').waitFor();
    expect(await active.locator('.lost-note').textContent()).toContain('Not loaded: changed pixels.');
    await choose('swipe');
    expect(await active.locator('.lost-note').isVisible()).toBe(false);
    await expect.poll(() => active.locator('.stage').evaluate((stage) => stage.scrollTop)).toBeGreaterThan(0);
    await context.close();
  });

  // R-1155
  it('rings only the change you are on', async () => {
    const at = (id: number) => ({ id, bbox: { x: 30, y: id * 200, width: 100, height: 40 }, rawDiffPixels: 4000, area: 4000, density: 1, centroid: { x: 80, y: id * 200 + 20 } });
    await open([shot('/checkout', 390, { clusters: [at(1), at(2), at(3)] })]);
    const marks = () => page.locator('.shot.is-active .pane-current .area').evaluateAll((all) => all.map((el) =>
      `${el.querySelector<SVGElement>('.ring')?.checkVisibility() ? 'ring' : ''}${getComputedStyle(el).outlineStyle === 'none' ? '' : 'line'}`));
    await expect.poll(marks).toEqual(['ring', 'line', 'line']);
    await page.keyboard.press('n');
    await expect.poll(marks).toEqual(['line', 'ring', 'line']);
    await page.keyboard.press('n');
    await expect.poll(marks).toEqual(['line', 'line', 'ring']);
    // R-1156: also when the other picture is not there.
    await context.route(/images\/[^/]*baseline/, (route) => route.abort());
    await page.reload();
    await expect.poll(marks).toEqual(['ring', 'line', 'line']);
    await context.close();
  });

  // R-1150
  it('keeps the names of both pictures above the marks in Swipe', async () => {
    await open([shot('/checkout', 390)], 1280, 500);
    const active = page.locator('.shot.is-active');
    await active.locator('.view-mode-btn[data-view-mode="swipe"]').click();
    const above = await active.evaluate((el) => {
      // A mark over all of it, and everything can be hit.
      for (const layer of el.querySelectorAll<HTMLElement>('.areas-layer')) layer.style.cssText = 'pointer-events: auto; top: -40px';
      return [...el.querySelectorAll<HTMLElement>('.pane:not(.pane-diff) figcaption')].map((name) => {
        // Both names have the same place.
        for (const other of el.querySelectorAll<HTMLElement>('figcaption')) other.style.pointerEvents = other === name ? 'auto' : 'none';
        const box = name.getBoundingClientRect();
        return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)!.tagName;
      });
    });
    expect(above).toEqual(['FIGCAPTION', 'FIGCAPTION']);
    await context.close();
  });

  // R-927
  it('does not say that the run is missing when its screenshot is', async () => {
    await open([newPage('/new-page', 390)]);
    await context.route('**/images/**', (route) => route.abort());
    await page.reload();
    expect(await page.locator('.shot.is-active .lost-note').textContent()).not.toContain('this run');
    await context.close();
  });

  // R-923
  it('shows the focus on the answer that was given, in a light contrast theme', async () => {
    await open([shot('/checkout', 390)]);
    await page.emulateMedia({ forcedColors: 'active', colorScheme: 'light' });
    await page.locator('.dock-actions .btn').first().click();
    const pressed = page.locator('.dock-actions .btn[aria-pressed="true"]');
    if ((await pressed.count()) === 0) await page.locator('.shot-link').first().click();
    await pressed.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const [ring, dock] = await pressed.evaluate((el) => [getComputedStyle(el).outlineColor, getComputedStyle(el.closest('.dock')!).backgroundColor]);
    expect([ring, dock]).toEqual(['rgb(0, 0, 0)', 'rgb(255, 255, 255)']);
  });

  // R-900
  it('goes to the change also when the pictures take long', async () => {
    await open([shot('/checkout', 390)], 390, 500);
    const place = () => page.locator('.shot.is-active .stage').evaluate((stage) => stage.scrollTop);
    await expect.poll(place).toBeGreaterThan(0);
    const usual = await place();
    await context.route('**/images/**', async (route) => { await new Promise((done) => setTimeout(done, 2_500)); await route.continue(); });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1_800);
    expect(await place()).toBeCloseTo(usual, -1);
    // R-920: the word stays in view although the page starts above the window.
    const isStuck = await page.locator('.shot.is-active .pane-current .frame').evaluate((el) => {
      const word = getComputedStyle(el, '::before');
      return [word.position, word.content, el.getBoundingClientRect().height > 1000 || el.getBoundingClientRect().top < 200];
    });
    expect(isStuck).toEqual(['sticky', '"Loading"', true]);
    if (process.env.REPORT_SHOTS) await page.screenshot({ path: `${process.env.REPORT_SHOTS}/slow-390.png` });
  });

  // R-892
  it('shows the focus on the chosen view, whose ring stands on the page', async () => {
    await open([shot('/checkout', 390)]);
    const chosen = page.locator('.shot.is-active .view-mode-btn[aria-pressed="true"]');
    await chosen.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    expect(await chosen.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
    const [ring, ground] = await chosen.evaluate((el) => [getComputedStyle(el).outlineColor, getComputedStyle(document.body).backgroundColor]);
    expect(ring).not.toBe('rgb(255, 255, 255)');
    expect(ring).not.toBe(ground);
  });

  // R-869
  it('shows the focus on a filter that is on', async () => {
    await open(Array.from({ length: 9 }, (_, i) => shot(`/page-${i}`, 390)));
    const all = page.locator('[data-list="all"]');
    await all.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const [ring, ground] = await all.evaluate((el) => [getComputedStyle(el).outlineColor, getComputedStyle(el).backgroundColor]);
    expect(await all.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
    expect(ring).not.toBe(ground);
  });

  // R-874
  it('brings the handle of the seam into view for a keyboard on a very small phone', async () => {
    await open([shot('/checkout', 390)], 320, 568);
    await page.locator('.shot.is-active .swipe-slider').focus();
    const box = (await page.locator('.shot.is-active .seam svg').boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(568);
  });

  // R-872, R-873
  it('shows every number of a table on a phone, and breaks no word on paper', async () => {
    const place = { route: `/invitations/${'5f'.repeat(32)}`, viewport: 390, browser: 'chromium' as const };
    const perf = [{ ...place, metrics: {}, violations: [{ metric: 'LCP', actual: 3000, budget: 2500, unit: 'ms' }], regressions: [{ metric: 'LCP', previous: 2000, current: 3000, unit: 'ms', deltaPct: 50 }] }];
    await open([passed('/')], 390, 844, { perf } as unknown as Partial<RunResult>);
    await page.goto(`${page.url().split('#')[0]}#perf-section`);
    await page.locator('#perf-section').waitFor();
    if (process.env.REPORT_SHOTS) await page.screenshot({ path: `${process.env.REPORT_SHOTS}/perf-390.png` });
    const outside = () => page.locator('#perf-section td').evaluateAll((cells) => cells.filter((cell) => cell.getBoundingClientRect().right > innerWidth || cell.scrollWidth > cell.clientWidth + 1).length);
    expect(await outside()).toBe(0);
    expect(await page.locator('#perf-section table').first().getAttribute('role')).toBe('table');
    await page.setViewportSize({ width: 718, height: 1000 });
    await page.emulateMedia({ media: 'print' });
    expect(await outside()).toBe(0);
    const lines = await page.locator('#perf-section th').evaluateAll((heads) => heads.flatMap((head) => [...head.textContent!.matchAll(/\S+/g)].map((word) => {
      const range = document.createRange();
      range.setStart(head.firstChild!, word.index);
      range.setEnd(head.firstChild!, word.index + word[0].length);
      return range.getClientRects().length;
    })));
    expect(Math.max(...lines)).toBe(1);
  });

  // R-857
  it('wraps a long page name on the pages of the checks', async () => {
    const place = { route: `/invitations/${'5f'.repeat(32)}`, viewport: 390, browser: 'chromium' as const };
    await open([passed('/')], 390, 844, { horizontalOverflow: [{ ...place, flagged: true, scrollWidth: 400, innerWidth: 390, elements: [{ selector: 'main', overflowPx: 10 }] }] } as unknown as Partial<RunResult>);
    await page.goto(`${page.url().split('#')[0]}#overflow-section`);
    await page.getByRole('heading', { name: place.route }).waitFor();
    expect(await page.evaluate(() => document.querySelector('#overflow-section')!.scrollWidth)).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  });

  it('leaves room for the picture at 200% zoom and on a phone on its side', async () => {
    for (const [width, height] of [[640, 400], [844, 390], [320, 256]] as const) {
      await open([shot('/checkout', 390), shot('/a/very/long/route/that/does/not/fit', 390)], width, height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      const stage = await page.locator('.shot.is-active .stage').boundingBox();
      expect(stage!.height).toBeGreaterThan(height * 0.8);
      await page.getByRole('button', { name: 'Yes, keep it' }).click();
      expect(await active()).toContain('/a/very/long');
      await context.close();
    }
  });

  it('keeps the focus on the page when what had it goes away', async () => {
    const focused = (): Promise<string> => page.evaluate(() => document.activeElement!.textContent!.trim());
    await open([shot('/checkout', 390), shot('/b', 390)], 390, 844);
    const list = page.getByRole('button', { name: 'All shots' });
    await list.click();
    expect(await list.getAttribute('aria-expanded')).toBe('true');
    await page.locator('.shot-link').last().click();
    expect(await list.getAttribute('aria-expanded')).toBe('false');
    expect(await focused()).toBe(await page.locator('.shot.is-active h2').textContent());
    await page.keyboard.press('a');
    await page.getByRole('button', { name: 'Yes, keep it' }).press('Enter');
    expect(await focused()).toBe('That’s everything reviewed');
  });

  it('switches the single-letter keys off, and remembers it', async () => {
    await open([shot('/a', 390), shot('/b', 390)]);
    await page.getByRole('button', { name: 'Keyboard shortcuts' }).click();
    await page.getByLabel('Use these keys').uncheck();
    await page.getByRole('button', { name: 'Close' }).click();
    await page.keyboard.press('a');
    expect(await active()).toBe('/a at 390 px');
    await page.reload();
    await page.keyboard.press('j');
    expect(await active()).toBe('/a at 390 px');
  });

  it('says that something was copied', async () => {
    await open([shot('/a', 390)]);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.keyboard.press('a');
    await page.locator('#next-steps .cmd button').first().click();
    await page.waitForFunction(() => document.querySelector('#live')!.textContent === 'Copied');
  });

  it('forgets an answer when the picture is another one', async () => {
    const ids: Array<string | undefined> = [];
    for (const image of [png, createTestPng(300, 1600, 10, 20, 30)]) {
      await open([shot('/a', 390, { currentImage: image })]);
      ids.push(await page.evaluate(() => document.body.dataset.runId));
      await context.close();
    }
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('shows what is selected in a contrast theme', async () => {
    await open([shot('/a', 390), shot('/a', 1280)]);
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    const backgrounds = await page.locator('.shot.is-active .seg button').evaluateAll((buttons) =>
      buttons.map((button) => getComputedStyle(button).backgroundColor));
    expect(new Set(backgrounds).size).toBe(2);
    // R-1077: also while it has the focus.
    for (const selector of ['.shot-link[aria-current="true"]', '.shot.is-active .sizes a[aria-current="true"]']) {
      await page.setViewportSize({ width: selector.startsWith('.shot.') ? 390 : 1280, height: 800 });
      const link = page.locator(selector).first();
      await link.focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      const [ring, text, back] = await link.evaluate((el) => [getComputedStyle(el).outlineColor, getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
      expect(ring).toBe(text);
      expect(ring).not.toBe(back);
    }
  });

  it('is large enough for a finger on a wide tablet', async () => {
    await open([shot('/a', 390), shot('/b', 390), passed('/c')], 1180, 820, { fingerprintCheck: { fields: ['os'], lines: ['os: baseline linux, current darwin'], missing: false, strictFailure: false } }, { hasTouch: true, isMobile: true });
    const small = await page.locator('button:visible, a:visible, summary:visible, input:visible:not([type="range"]), label:visible').evaluateAll((all) =>
      all.filter((el) => el.closest('label') === null || el.tagName === 'LABEL')
        .filter((el) => el.getBoundingClientRect().height < 44)
        .map((el) => `${el.className} ${el.textContent!.trim().slice(0, 30)} ${el.getBoundingClientRect().height}`));
    expect(small).toEqual([]);
  });

  it('opens at the top of a small window, with the warnings in view', async () => {
    await open([shot('/a', 390), shot('/b', 390)], 320, 568, { accessibilityFailure: '1 violation: color-contrast' });
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => scrollY)).toBe(0);
  });

  it('names the pages that were not checked on a phone and on paper', async () => {
    await open([shot('/a', 390)], 390, 844, { notChecked: ['/pricing', '/about'] });
    const name = page.getByText('/pricing');
    expect(await name.isVisible()).toBe(false);
    await page.getByText('2 pages not checked').click();
    expect(await name.isVisible()).toBe(true);
    await page.getByText('2 pages not checked').click();
    await page.emulateMedia({ media: 'print' });
    expect(await name.isVisible()).toBe(true);
  });

  it('prints the heading and the pictures of the first shot on one sheet', async () => {
    await open([shot('/a', 390), shot('/b', 390)], 1280, 800, { accessibilityFailure: '1 violation: color-contrast' });
    await page.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 718, height: 1047 });
    const picture = (await page.locator('.shot.is-active .frame img').first().boundingBox())!;
    expect(picture.y + picture.height).toBeLessThan(1047);
  });

  it('keeps the height of the header on a phone when there is nothing to open in it', async () => {
    await open([], 390, 844);
    expect((await page.locator('.rail-top').boundingBox())!.height).toBeGreaterThanOrEqual(52);
  });

  it('prints every shot that needs a look, without the controls', async () => {
    const suggestedFix = { fixType: 'css', category: 'other', patch: '.a { color: red; }', confidence: 0.8, explanation: 'Put the color back.' } as DiffResult['suggestedFix'];
    await open([shot('/a', 390, { suggestedFix }), shot('/b', 390), passed('/c')]);
    await page.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
    expect(await page.locator('.shot:visible').count()).toBe(2);
    expect(await page.locator('.toolbar:visible, .dock:visible, .rail-list:visible, button:visible').count()).toBe(0);
  });

  it.each(['swipe', 'flip', 'diff', 'onion'])('prints both pictures side by side after %s, and then shows that view again', async (view) => {
    await open([shot('/a', 390)], 1280, 900);
    await page.click(`.view-mode-btn[data-view-mode="${view}"]`);
    if (view === 'flip') await page.click('.flip-btn');
    const state = (): Promise<unknown> => page.evaluate(() => {
      const active = document.querySelector<HTMLElement>('.shot.is-active')!;
      const boxes = ['.pane-baseline', '.pane-current'].map((name) => active.querySelector(`${name} .frame`)!);
      return {
        view: active.dataset.viewMode, isFlipped: active.classList.contains('is-flipped'),
        seen: boxes.map((box) => box.checkVisibility() && getComputedStyle(box).clipPath === 'none'), seam: active.querySelector('.seam')?.checkVisibility() ?? false,
      };
    });
    const before = await state();
    await page.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
    await expect.poll(state).toMatchObject({ view: 'side-by-side', seen: [true, true], seam: false });
    await page.emulateMedia({ media: 'screen', reducedMotion: 'reduce' });
    await expect.poll(state).toEqual(before);
  });

  it('prints a long fix, a long error and a long finding in full', async () => {
    const patch = `.a { box-shadow: inset 0 0 0 1px var(--color-${'very-long-name-'.repeat(12)}); }`;
    const suggestedFix = { fixType: 'css', category: 'other', patch, confidence: 0.8, explanation: 'Put it back.' } as DiffResult['suggestedFix'];
    const aiAnalysis = { classification: 'regression', severity: 'high', confidence: 0.9, explanation: 'The button is gone. '.repeat(40) } as DiffResult['aiAnalysis'];
    const broken = Object.assign(new Error('A plugin broke'), { stack: Array.from({ length: 30 }, (_, n) => `line ${n}`).join('\n') });
    await open([shot('/a', 390, { suggestedFix, aiAnalysis })], 620, 900, {}, {}, [broken]);
    await page.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
    const cut = await page.locator('.fix-code:visible, .error-stack:visible, .finding:visible, .table-scroll:visible').evaluateAll((all) =>
      [all.map((el) => el.className).join(), ...all.filter((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1).map((el) => `cut: ${el.className}`)]);
    expect(cut).toEqual(['error-stack,finding,fix-code']);
  });
  it('prints the pictures of a shot with open details, and marks the change on every shot', async () => {
    const aiAnalysis = { classification: 'regression', severity: 'high', confidence: 0.9, explanation: 'Gone.' } as DiffResult['aiAnalysis'];
    await open([shot('/a', 390, { aiAnalysis }), shot('/b', 390, { aiAnalysis })], 794, 1123);
    await page.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
    expect(await page.locator('.shot .stage:visible').count()).toBe(2);
    const other = page.locator('.shot:not(.is-active) .pane-current .area.is-current');
    expect(await other.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid');
    // R-1170: one that was looked at has a ring too, and one mark is enough.
    await page.emulateMedia({ media: 'screen' });
    await page.keyboard.press('j');
    await page.waitForTimeout(200);
    await page.emulateMedia({ media: 'print' });
    expect(await page.locator('.shot:not(.is-active) .ring:visible').count()).toBe(0);
    expect(await page.locator('.shot.is-active .pane-current .ring:visible').count()).toBe(1);
  });

  it('shows the whole reason on a phone when there are no details to open', async () => {
    await open([shot('/a', 390, { status: 'error', error: `net::ERR_CONNECTION_REFUSED at http://localhost:3000/${'long/'.repeat(30)}`, baselineImage: undefined, currentImage: undefined, diffImage: undefined, clusters: undefined })], 320, 568);
    const finding = page.locator('.shot.is-active .finding');
    expect(await page.locator('.shot.is-active [data-action="details"]').count()).toBe(0);
    expect(await finding.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    expect(await finding.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  });

  it('names the change in the toolbar, and keeps the handle off it', async () => {
    await open([shot('/a', 390)], 1600, 900);
    const name = page.locator('.shot.is-active .jump-name');
    await expect.poll(() => name.textContent()).toBe('button.pay');
    await page.keyboard.press('n');
    expect(await page.locator('.shot.is-active .jump-name').textContent()).toBe('');
    await page.keyboard.press('p');
    await page.keyboard.press('2');
    const box = async (selector: string): Promise<{ y: number; height: number }> =>
      (await page.locator(`.shot.is-active .pane-current ${selector}`).boundingBox())!;
    const [area, handle] = [await box('.area.is-current'), await box('.seam svg')];
    expect(handle.y).toBeGreaterThan(area.y + area.height);
  });
  it('keeps a long verdict out of the button beside it with text of twice the size', async () => {
    const large = await chromium.launch({ args: ['--blink-settings=defaultFontSize=32'] });
    try {
      await open([shot('/a', 390)], 320, 568, { accessibilityFailure: '1 violation: color-contrast' });
      const twice = await large.newPage({ viewport: { width: 320, height: 568 } });
      await twice.goto(page.url());
      const [verdict, button] = [(await twice.locator('.verdict').first().boundingBox())!, (await twice.locator('.rail-top button:visible').first().boundingBox())!];
      expect(button.y).toBeGreaterThanOrEqual(verdict.y + verdict.height - 1);
      expect(await twice.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    } finally {
      await large.close();
    }
  });

  // R-1060
  it('puts the widths below the name of a page with text of twice the size, unless it is short', async () => {
    const large = await chromium.launch({ args: ['--blink-settings=defaultFontSize=32'] });
    try {
      for (const [name, isBelow] of [['/account/organisations/settings', true], ['/a', false]] as const) {
        await open([shot(name, 390), shot(name, 1280)], 390, 844);
        const twice = await large.newPage({ viewport: { width: 390, height: 844 } });
        await twice.goto(page.url());
        const title = twice.locator('.shot.is-active .shot-title');
        const [text, sizes] = [(await title.locator('h2').boundingBox())!, (await title.locator('.sizes').boundingBox())!];
        expect(sizes.y >= text.y + text.height, name).toBe(isBelow);
        expect(sizes.x + sizes.width).toBeLessThanOrEqual(390);
        expect(text.height).toBeLessThanOrEqual(isBelow ? 110 : 40);
        // R-1079
        await twice.setViewportSize({ width: 320, height: 640 });
        await twice.keyboard.press('?');
        expect(await twice.locator('#keys').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      }
    } finally {
      await large.close();
    }
  });

  it.each([[360, 640], [375, 667], [390, 844]])('leaves room for the picture beside many notices at %i x %i', async (width, height) => {
    await open([shot('/a', 390)], width, height, {
      otherPages: ['Instead of /account, /account/orders, /settings, /billing, /reports and 4 more the app showed /login. If the login has expired, save a new one to .auth/state.json and run this again.'],
      accessibilityFailure: '3 violations: color-contrast, label, link-name',
      notChecked: ['/old', '/more'],
      notCheckedReasons: { '/old': 'it answered HTTP 404', '/more': 'the crawl stops after 50 addresses' },
    });
    const box = async (selector: string) => (await page.locator(selector).first().boundingBox())!;
    // The question stays in view, and the page scrolls when the rest needs more.
    let question = await box('.dock');
    expect(question.y + question.height).toBeLessThanOrEqual(height + 1);
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    const picture = await box('.shot.is-active .stage');
    question = await box('.dock');
    expect(picture.height).toBeGreaterThan(200);
    expect(picture.y).toBeGreaterThanOrEqual(0);
    expect(picture.y + picture.height).toBeLessThanOrEqual(question.y + 1);
    const notices = page.locator('.notices');
    expect(await notices.getAttribute('tabindex')).toBe('0');
    // It says that there is more, until the end is in view.
    const said = () => notices.evaluate((el) => getComputedStyle(el, '::after').content);
    expect(await said()).toBe('"More below"');
    await notices.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect.poll(said).toBe('none');
  });

  // R-1168
  it.each([[320, 640], [360, 640], [390, 664]])('shows the change after an answer below notices and long names at %i x %i', async (width, height) => {
    const name = '/account/organisations/north-european-logistics-department/settings/notifications/preferences';
    await open(['/2024', '/2025', '/2026'].map((year) => shot(name + year, 390)), width, height, {
      otherPages: ['Instead of /account, /account/orders, /settings, /billing, /reports and 4 more the app showed /login. If the login has expired, save a new one to .auth/state.json and run this again.'],
      accessibilityFailure: '3 violations: color-contrast, label, link-name',
    });
    await page.getByRole('button', { name: 'Yes, keep it' }).click();
    await page.locator('#undo').waitFor();
    await page.waitForTimeout(600);
    const seen = await page.evaluate(() => {
      const [stage, undo, dock] = ['.shot.is-active .stage', '#undo', '.dock'].map((selector) => document.querySelector(selector)!.getBoundingClientRect());
      return { height: Math.min(undo!.top, dock!.top) - Math.max(0, stage!.top), below: dock!.bottom - innerHeight };
    });
    expect(seen.height).toBeGreaterThan(180);
    expect(seen.below).toBeLessThanOrEqual(1);
  });

  // R-1180, R-1182: the picture ran over the undo line and under the question.
  it.each([[320, 568, 16], [640, 360, 16], [390, 844, 32], [320, 640, 16]])('keeps the change, the undo line and the tools reachable at %i x %i with %i px text', async (width, height, size) => {
    const name = '/account/organisations/north-european-logistics-department/settings/notifications/preferences';
    await open(['/2024', '/2025', '/2026'].map((year) => shot(name + year, 390)), width, height, { accessibilityFailure: '3 violations: color-contrast, label, link-name' });
    if (size !== 16) {
      const session = await context.newCDPSession(page);
      await session.send('Page.setFontSizes', { fontSizes: { standard: size, fixed: size } });
      await page.reload();
    }
    await page.getByRole('button', { name: 'Yes, keep it' }).click();
    const undo = page.locator('[data-action="undo"]');
    await undo.waitFor();
    const below = async () => {
      const [stage, line] = [(await page.locator('.shot.is-active .panes').locator('..').boundingBox())!, (await page.locator('#undo').boundingBox())!];
      return stage.y + stage.height - line.y;
    };
    // The next change is there first, and then it is scrolled to.
    await expect.poll(below, { timeout: 3_000 }).toBeLessThanOrEqual(1);
    const hidden: string[] = [];
    for (const control of await page.locator('.shot.is-active :is(.toolbar button, .sizes a)').all()) {
      if (!(await control.isVisible())) continue;
      await control.focus();
      await page.waitForTimeout(50);
      const isSeen = await control.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return [0.15, 0.5, 0.85].some((part) => el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height * part)));
      });
      if (!isSeen) hidden.push((await control.textContent())!);
    }
    expect(hidden).toEqual([]);
    await undo.click();
    expect(await page.locator('#undo').isVisible()).toBe(false);
  });

  // R-1300
  it('zooms the picture with two fingers in Swipe', async () => {
    await open([shot('/', 390)], 390, 844, {}, { hasTouch: true, isMobile: true });
    expect(await page.locator('.shot.is-active').getAttribute('data-view-mode')).toBe('swipe');
    await page.locator('.shot.is-active .stage').evaluate((el) => el.scrollIntoView());
    const box = (await page.locator('.shot.is-active .stage').boundingBox())!;
    const cdp = await context.newCDPSession(page);
    const at = Math.round(box.y + Math.min(box.height / 2, 200));
    for (let i = 0; i <= 12; i++) {
      const d = 20 + i * 9;
      await cdp.send('Input.dispatchTouchEvent', { type: i ? 'touchMove' : 'touchStart', touchPoints: [{ x: 195 - d, y: at - d / 2, id: 1 }, { x: 195 + d, y: at + d / 2, id: 2 }] });
      await page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => page.evaluate(() => visualViewport!.scale)).toBeGreaterThan(1.5);
  });

  // R-1193: the notices and the undo line left 17 px of the picture.
  it.each([[1024, 450], [1024, 487], [1024, 600, 'a-long-name/'.repeat(16)], [900, 602], [641, 602], [641, 640, 'a-long-name/'.repeat(16)], [1280, 800]])('has room for the picture at %i x %i, and shows the change above the question', async (width, height, more = '') => {
    await open(['/a', '/b', '/c'].map((path) => shot(`${path}${more}`, 390)), width, height, { accessibilityFailure: '3 violations: color-contrast, label, link-name' });
    await page.getByRole('button', { name: 'Yes, keep it' }).click();
    await page.waitForTimeout(500);
    const [stage, dock, area] = await Promise.all(['.shot.is-active .stage', '#dock', '.shot.is-active .area'].map(async (part) => (await page.locator(part).first().boundingBox())!));
    expect(Math.min(stage!.y + stage!.height, dock!.y) - stage!.y).toBeGreaterThan(160);
    expect(dock!.y + dock!.height).toBeLessThanOrEqual(height + 1);
    expect(area!.y).toBeGreaterThanOrEqual(0);
    // R-1211, R-1212: the undo line was behind the question, and so was the change.
    const undo = (await page.locator('#undo').boundingBox())!;
    expect(undo.y + undo.height).toBeLessThanOrEqual(dock!.y + 1);
    expect(area!.y + Math.min(area!.height, 20)).toBeLessThanOrEqual(undo.y);
    // R-1213
    for (const control of await page.locator('.shot.is-active :is(button, .stage), #undo button').all()) {
      if (!(await control.isVisible())) continue;
      await control.focus();
      await page.waitForTimeout(50);
      const [box, foot] = [(await control.boundingBox())!, (await page.locator('.foot').boundingBox())!];
      if (box.y < foot.y) expect(box.y + Math.min(box.height, 224)).toBeLessThanOrEqual(foot.y + 1);
    }
  });

  // R-1227: the name and the tools went out of sight, although the change was in view.
  it('leaves the name where it is when the change is in view after an answer', async () => {
    await open(['/a', '/b'].map((path) => shot(path, 390)), 1366, 480, { accessibilityFailure: '3 violations: color-contrast, label, link-name' });
    const top = async (): Promise<number> => (await page.locator('.shot.is-active h2').boundingBox())!.y;
    const before = await top();
    await page.getByRole('button', { name: 'Yes, keep it' }).click();
    await page.waitForTimeout(500);
    expect(await top()).toBeCloseTo(before, 0);
  });

  // R-1241: it went below the notices.
  it.each([[901, 485], [1024, 525], [1280, 445]])('never scrolls the name below the notices after an answer at %i x %i', async (width, height) => {
    const fingerprintCheck = { fields: ['os'], lines: ['os: baseline linux, current darwin'], missing: false, strictFailure: false };
    await open(['/a', '/checkout', `/${'long-name/'.repeat(12)}`, '/d'].map((path) => shot(path, 390)), width, height, { fingerprintCheck, accessibilityFailure: '3 violations: color-contrast, label, link-name' });
    for (let i = 0; i < 3; i++) {
      await page.getByRole('button', { name: 'Yes, keep it' }).click();
      await page.waitForTimeout(400);
      const name = (await page.locator('.shot.is-active h2').boundingBox())!;
      const main = (await page.locator('.main').boundingBox())!;
      expect(name.y + name.height - main.y, `answer ${i + 1}`).toBeGreaterThan(20);
    }
  });

  // R-1252: `.main` cut it off on three sides.
  it('draws the focus ring of the screenshots inside', async () => {
    await open([shot('/a', 390)], 1280, 900);
    const stage = page.locator('.shot.is-active .stage');
    for (let i = 0; i < 40 && !(await stage.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
    // The whole line, also where a picture or a caption would cover it.
    const { ring, line } = await stage.evaluate((el) => {
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.color = 'var(--ink)';
      return { ring: [getComputedStyle(el).borderStyle, getComputedStyle(el).borderWidth, getComputedStyle(el).borderColor], line: getComputedStyle(probe).color };
    });
    expect(ring).toEqual(['solid', '2px', line]);
    const box = (await stage.boundingBox())!;
    const picture = PNG.sync.read(await page.screenshot({ clip: { x: box.x, y: box.y, width: box.width, height: 2 } }));
    const colors = new Set(Array.from({ length: picture.width - 4 }, (_, x) => picture.data.subarray((x + 2) * 4, (x + 2) * 4 + 3).join()));
    expect(colors.size).toBe(1);
    expect(line).toBe(`rgb(${[...colors][0]!.replaceAll(',', ', ')})`);
  });

  // R-1228
  it('brings the change into view after an answer on a phone held sideways', async () => {
    await open(['/a', `/${'long-name/'.repeat(12)}`].map((path) => shot(path, 390)), 667, 375);
    await page.getByRole('button', { name: 'Yes, keep it' }).click();
    await page.waitForTimeout(500);
    const area = (await page.locator('.shot.is-active .area').first().boundingBox())!;
    expect(area.y).toBeGreaterThan(0);
    expect(area.y + area.height).toBeLessThanOrEqual(375);
  });

  // R-1192
  it.each([390, 800])('prints the shots also while the list is open at %i px', async (width) => {
    await open([shot('/a', 390), shot('/b', 390)], width, 844);
    await page.locator('.rail-toggle').click();
    expect(await page.locator('.main').isVisible()).toBe(false);
    await page.emulateMedia({ media: 'print' });
    expect(await page.locator('.main').isVisible()).toBe(true);
  });

  // R-1181: narrow paper gets the rules for phones.
  it('prints no shot over the next one on narrow paper', async () => {
    await open([shot('/a', 390), shot('/b', 390)], 480, 700);
    await page.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
    const over = await page.evaluate(() => [...document.querySelectorAll('.shot .shot-body')].map((body) => Math.round(body.scrollHeight - body.getBoundingClientRect().height)));
    expect(over).toHaveLength(2);
    for (const pixels of over) expect(pixels).toBeLessThanOrEqual(1);
  });

  // R-1183
  it('keeps the undo line and the way to the next step in view on the end page and in a long list', async () => {
    await open(Array.from({ length: 20 }, (_, i) => shot(`/page-${i}`, 390)), 390, 844);
    const inView = async (selector: string): Promise<void> => {
      const box = (await page.locator(selector).boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(845);
    };
    await page.locator('.rail-toggle').click();
    await inView('.rail-foot');
    await page.locator('.rail-toggle').click();
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press('x');
      await page.waitForTimeout(30);
    }
    await page.locator('#next-steps').waitFor();
    await inView('#undo');
    await inView('.rail-toggle');
  });

  it.each([[390, 844], [1280, 560], [1280, 800]])('shows the note that has the focus above the line about more notes at %i x %i', async (width, height) => {
    const many = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`/page-${i}`, i % 2 ? 'it answered HTTP 404' : 'the crawl stops after 50 addresses']));
    await open([shot('/a', 390)], width, height, {
      otherPages: ['Instead of /account, /account/orders, /settings, /billing, /reports and 4 more the app showed /login. If the login has expired, save a new one to .auth/state.json and run this again.'],
      accessibilityFailure: '3 violations: color-contrast, label, link-name',
      notChecked: Object.keys(many),
      notCheckedReasons: many,
    });
    const covered = async (): Promise<string[]> => {
      const summaries = page.locator('.notices summary');
      const found: string[] = [];
      for (let i = 0; i < (await summaries.count()); i++) {
        await summaries.nth(i).focus();
        await page.waitForTimeout(100);
        const gap = await summaries.nth(i).evaluate((el) => {
          const box = el.closest('.notices')!;
          const line = getComputedStyle(box, '::after').content === 'none' ? 0 : 22;
          return box.getBoundingClientRect().bottom - line - el.getBoundingClientRect().bottom;
        });
        if (gap < -1) found.push(`${i}: ${gap}`);
      }
      return found;
    };
    expect(await page.locator('.notices summary').count()).toBeGreaterThan(1);
    expect(await covered()).toEqual([]);
  });

  it('shows the verdict and the progress above an opened list on a phone', async () => {
    await open(Array.from({ length: 20 }, (_, i) => shot(`/page-${i}`, 390)), 390, 844);
    await page.locator('.rail-top button:visible').first().click();
    const box = async (selector: string) => (await page.locator(selector).first().boundingBox())!;
    const [progress, filter] = [await box('.rail-top .progress'), await box('.rail-filter')];
    expect(progress.height).toBeGreaterThan(0);
    expect(progress.y + progress.height).toBeLessThanOrEqual(filter.y);
  });

  it.each([[320, 256], [640, 400], [320, 568]])('never hides the focus behind the footer of the list at %i x %i', async (width, height) => {
    await open(Array.from({ length: 20 }, (_, i) => shot(`/page-${i}`, 390)), width, height);
    await page.locator('.rail-top button:visible').first().click();
    const covered: string[] = [];
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      const text = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        if (!el.closest('.rail-list')) return null;
        const { left, top, width: w, height: h } = el.getBoundingClientRect();
        const seen = [0.1, 0.5, 0.9].some((part) => el.contains(document.elementFromPoint(left + w / 2, top + h * part)));
        return seen ? null : el.textContent;
      });
      if (text !== null) covered.push(text);
    }
    expect(covered).toEqual([]);
  });

  it('keeps the list usable in a low window, and on the shot you are on', async () => {
    await open(Array.from({ length: 20 }, (_, i) => shot(`/page-${i}`, 390)), 1280, 560);
    expect(await page.locator('.verdict').boundingBox().then((box) => box!.y)).toBeGreaterThan(0);
    for (let i = 0; i < 12; i++) await page.keyboard.press('j');
    const top = async (selector: string): Promise<DOMRect> =>
      page.locator(selector).evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
    const row = await top('.shot-link[aria-current]');
    expect(row.top).toBeGreaterThanOrEqual(0);
    expect(row.bottom).toBeLessThanOrEqual((await top('.rail-foot')).top);
  });

  // R-1013
  it('gives a long page name the whole row on a phone, and a short one shares it with the widths', async () => {
    // R-1032: from 41 characters on.
    const long = '/account/organisations/settings/members/1';
    await open([shot(long, 390), shot(long, 1280), shot('/z', 390), shot('/z', 1280)], 320, 640);
    const boxes = async () => {
      const title = page.locator('.shot.is-active .shot-title');
      return [(await title.locator('h2').boundingBox())!, (await title.locator('.sizes').boundingBox())!, (await title.boundingBox())!] as const;
    };
    const [name, sizes, whole] = await boxes();
    expect(name.y + name.height).toBeLessThanOrEqual(sizes.y);
    expect(whole.height).toBeLessThan(100);
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    const [shortName, besides] = await boxes();
    expect(shortName.x + shortName.width).toBeLessThanOrEqual(besides.x);
  });

  it('shows the size you are looking at, on a phone and on paper', async () => {
    const widths = [320, 390, 768, 1024, 1280, 1440];
    await open(widths.map((width) => shot('/a', width)), 390, 844);
    for (let i = 1; i < widths.length; i++) {
      await page.keyboard.press('j');
      const own = page.locator('.shot.is-active .sizes [aria-current]');
      expect(await own.textContent()).toContain(`${widths[i]} px`);
      const [chip, row] = [(await own.boundingBox())!, (await page.locator('.shot.is-active .sizes').boundingBox())!];
      expect(chip.x).toBeGreaterThanOrEqual(row.x - 1);
      expect(chip.x + chip.width).toBeLessThanOrEqual(row.x + row.width + 1);
    }
    expect(await page.locator('.sizes [aria-current]').count()).toBe(widths.length);
    // With the keyboard: each size is in view while it has the focus, and so is its ring.
    const sizes = page.locator('.shot.is-active .sizes');
    await sizes.locator('a').first().focus();
    for (let i = 0; i < widths.length; i++) {
      const [link, row] = [(await sizes.locator('a:focus').boundingBox())!, (await sizes.boundingBox())!];
      expect(link.x).toBeGreaterThanOrEqual(row.x - 1);
      expect(link.x + link.width).toBeLessThanOrEqual(row.x + row.width + 1);
      expect(await sizes.locator('a:focus').evaluate((el) => parseFloat(getComputedStyle(el).outlineOffset))).toBeLessThan(0);
      await page.keyboard.press('Tab');
    }
  });

  it('closes the details on a phone when you choose how to compare', async () => {
    await open([shot('/a', 390)], 390, 844);
    const stage = page.locator('.shot.is-active .stage');
    await page.getByRole('button', { name: 'Details' }).click();
    expect(await stage.isVisible()).toBe(false);
    await page.getByRole('button', { name: 'Flip', exact: true }).click();
    expect(await stage.isVisible()).toBe(true);
    expect(await page.getByRole('button', { name: 'Details' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('shows the current shot in the list as soon as a report opens in a low window', async () => {
    await open(Array.from({ length: 20 }, (_, i) => shot(`/page-${i}`, 390)), 1280, 450);
    const row = await page.locator('.shot-link[aria-current]').boundingBox();
    expect(row!.y + row!.height).toBeLessThanOrEqual(450);
  });

  it.each([[375, 667], [390, 844], [1280, 800], [768, 1024]])('keeps the question and the position on one row at %i px', async (width, height) => {
    await open(Array.from({ length: 20 }, (_, i) => shot(`/page-${i}`, 390)), width, height);
    const middle = (selector: string): Promise<number> => page.locator(selector).evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect();
      return (top + bottom) / 2;
    });
    expect(Math.abs(await middle('#dock-q') - await middle('.dock-pos'))).toBeLessThan(8);
  });

  it('does not show the next shot as answered after a tap', async () => {
    await open([shot('/a', 390), shot('/b', 390, { diffPercentage: 7 })], 390, 844, {}, { isMobile: true, hasTouch: true });
    await page.getByRole('button', { name: 'No, it’s a bug' }).tap();
    const color = (name: string): Promise<string> =>
      page.getByRole('button', { name }).evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(await page.locator('#dock-pos').textContent()).toBe('2 of 2');
    // The browser takes the finger for a pointer a moment later.
    await page.waitForFunction(() => document.querySelector('.dock-actions .btn:hover:not(:active)'));
    expect(await color('No, it’s a bug')).toBe(await color('It changes every run'));
  });

  it('offers no list on a phone when nothing was compared', async () => {
    await open([], 390, 844);
    expect(await page.locator('.rail-toggle').count()).toBe(0);
  });

  it('wraps a long page address in the next steps', async () => {
    await open([shot(`/${'a-long-part-of-an-address-'.repeat(5)}`, 390)], 320, 568);
    await page.locator('.rail-toggle').click();
    await page.locator('.rail-foot .btn').click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  });

  it('keeps "Undo" on the screen after an answer about a long address', async () => {
    await open([shot(`/${'part_of_an_address/'.repeat(5)}`, 390), shot('/b', 390)], 320, 568);
    await page.locator('.dock-actions .btn').first().click();
    const { x, width } = (await page.locator('#undo button').boundingBox())!;
    expect(x + width).toBeLessThanOrEqual(320);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  });

  // R-966: a file in the way stands for a disk that nobody can write to.
  it('says which folder it could not make', async () => {
    const { dir, cleanup } = createTempDir();
    cleanups.push(cleanup);
    writeFileSync(join(dir, 'file'), '');
    expect(() => new HTMLReporter().writeReport({ diffs: [], config: {} } as unknown as RunResult, join(dir, 'file', 'report'))).toThrow(`Could not make the folder for the report, ${join(dir, 'file', 'report')}. Can this user write there?`);
  });

  // R-949
  it('keeps the parts of a Hebrew address in order in the undo line and the next steps', async () => {
    const route = '/מוצרים/abc/דף-1';
    await open([shot(route, 390), shot(route, 768)]);
    await page.locator('.dock-actions .btn').first().click();
    expect(await page.locator('#undo bdi').textContent()).toBe(route);
    expect(await page.locator('#undo span').textContent()).toContain(': ' + route);
    expect(await page.locator('#next-steps p bdi').allTextContents()).toEqual([route]);
    // R-969
    expect(await page.locator('#next-steps .to-list bdi').allTextContents()).toEqual([route]);
  });

  // R-948: the pictures must not move while you step through the changes.
  // R-983
  it('shows the actual size at 1024 px, and turns it off where there is no button for it', async () => {
    await open([shot('/a', 390)], 1024, 800);
    const zoom = page.locator('.shot.is-active [data-action="zoom"]');
    const isFull = () => page.locator('.zoom-full').count();
    expect(await zoom.isVisible()).toBe(true);
    await zoom.click();
    expect(await isFull()).toBe(1);
    await page.setViewportSize({ width: 900, height: 800 });
    await expect.poll(isFull).toBe(0);
    expect(await zoom.isVisible()).toBe(false);
    expect(await zoom.getAttribute('aria-pressed')).toBe('false');
    for (const expected of [1, 0]) {
      await page.keyboard.press('z');
      expect(await isFull()).toBe(expected);
    }
  });

  // R-984
  it('prints every shot side by side, also those that somebody has looked at in another view', async () => {
    await open([shot('/a', 390), shot('/b', 390), shot('/c', 390)], 1280, 800);
    const views = () => page.locator('.shot').evaluateAll((all) => all.map((el) => (el as HTMLElement).dataset.viewMode));
    for (const key of ['2', 'a', '3', 'a', '4']) await page.keyboard.press(key);
    const before = await views();
    expect(new Set(before).size).toBeGreaterThan(1);
    await page.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
    await expect.poll(views).toEqual(before.map(() => 'side-by-side'));
    await page.emulateMedia({ media: 'screen', reducedMotion: 'reduce' });
    await expect.poll(views).toEqual(before);
  });

  // R-986
  it('keeps the parts of a right-to-left address together in a command, and copies it as it is', async () => {
    const route = '/منتجات/أحذية/جديد';
    await open([shot(route, 390)], 390, 844);
    await page.keyboard.press('a');
    const command = page.locator('#next-steps .cmd pre').first();
    expect(await command.textContent()).toContain(`--filter '${route}'`);
    expect(await command.locator('bdi').allTextContents()).toEqual([route]);
  });

  // R-967: nor when somebody changes the view, or goes to a shot with one change.
  it.each([901, 960, 980, 1007, 1008, 1024, 1055, 1056, 1135, 1136, 1279, 1280, 1365, 1366, 1440, 1583, 1584].flatMap((width) => [[width, false], [width, true]] as const))('keeps the toolbar on one row in every view, at %i px (touch: %s)', async (width, hasTouch) => {
    const one = shot('/one', 390);
    await open([shot('/a', 390), { ...one, clusters: one.clusters!.slice(0, 1) }], width, 800, undefined, { hasTouch, isMobile: hasTouch });
    const heights = new Set<number>();
    for (const id of await page.locator('.shot').evaluateAll((all) => all.map((el) => el.id))) {
      await page.evaluate((hash) => { location.hash = hash; }, id);
      await page.locator(`[id="${id}"].is-active`).waitFor();
      for (const key of ['1', '2', '3', '4', '5']) {
        await page.keyboard.press(key);
        heights.add(await page.locator('.shot.is-active .toolbar').evaluate((el) => (el as HTMLElement).offsetHeight));
      }
    }
    expect(heights.size).toBe(1);
  });

  it.each([901, 1100, 1280, 1366, 1440, 1600])('keeps the pictures in place for a long, a short and no name of the change, at %i px', async (width) => {
    const names = ['main > section.checkout-summary > ul', 'nav.top'];
    await open([shot('/a', 390, { clusters: names.map((targetSelector, i) => ({ ...shot('/a', 390).clusters![0], targetSelector })) })], width, 800);
    const top = () => page.evaluate(() => Math.round(document.querySelector('.shot.is-active .stage')!.getBoundingClientRect().top + scrollY));
    const [name, first] = [page.locator('.shot.is-active .jump-name'), await top()];
    await expect.poll(() => name.textContent()).toBe(names[0]);
    await page.keyboard.press('n');
    expect(await name.textContent()).toBe(names[1]);
    expect(await top()).toBe(first);
    await name.evaluate((el) => { el.textContent = ''; });
    expect(await top()).toBe(first);
  });

  it('says how many pages a search found', async () => {
    await open([shot('/a', 390), shot('/ab', 390), ...Array.from({ length: 20 }, (_, i) => shot(`/${i}`, 390))]);
    const said = (text: string): Promise<unknown> => page.waitForFunction((t) => document.querySelector('#live')?.textContent === t, text);
    await page.locator('#route-search').fill('a');
    await said('2 pages match');
    await page.locator('#route-search').fill('zzz');
    await said('No pages match');
  });

  it('names the page of the links in the list', async () => {
    await open([shot('/a', 390), shot('/b', 390)]);
    expect(await page.getByRole('group', { name: '/b' }).getByRole('link').count()).toBe(1);
  });

  it('shows a command in an error as code', async () => {
    await open([shot('/gone', 390, { status: 'error', diffPercentage: 0, clusters: [], error: 'It is gone. Run `frontguard prune-baselines --apply`.' })]);
    expect(await page.locator('.finding code').textContent()).toBe('frontguard prune-baselines --apply');
  });

  describe('versions of different sizes', () => {
    // A change is blue. The baseline and the new version have one each, in the same place.
    const picture = (width: number, height: number): Buffer => {
      const image = PNG.sync.read(createTestPng(width, height, 240, 240, 240));
      for (let y = 100; y < 160; y++) for (let x = 40; x < 140; x++) image.data.set([20, 60, 200, 255], (y * width + x) * 4);
      return PNG.sync.write(image);
    };
    const area = { id: 1, bbox: { x: 40, y: 100, width: 100, height: 60 }, rawDiffPixels: 6000, area: 6000, density: 1, centroid: { x: 90, y: 130 }, targetSelector: 'a' };

    // R-841, R-844
    it.each([[390, 1600, 390, 900], [1280, 900, 1280, 900], [600, 300, 390, 3000]])('print side by side at one scale, also from the actual size: %i×%i and %i×%i', async (oldWidth, oldHeight, width, height) => {
      await open([shot('/a', 390, { baselineImage: picture(oldWidth, oldHeight), currentImage: picture(width, height), diffImage: picture(Math.max(oldWidth, width), Math.max(oldHeight, height)), clusters: [area] })], 718, 1047);
      await page.evaluate(() => document.querySelector('.stage')!.classList.add('zoom-full'));
      await page.emulateMedia({ media: 'print', reducedMotion: 'reduce' });
      const box = await page.evaluate(() => {
        const of = (name: string): { x: number; y: number; width: number; height: number; right: number } => document.querySelector(name)!.getBoundingClientRect().toJSON();
        return { baseline: of('.pane-baseline img'), current: of('.pane-current img'), area: of('.pane-current .area') };
      });
      const scale = box.current.width / width;
      expect(box.baseline.width / oldWidth).toBeCloseTo(scale, 2);
      expect(box.baseline.height / oldHeight).toBeCloseTo(scale, 2);
      expect(box.current.height / height).toBeCloseTo(scale, 2);
      expect(box.current.x).toBeGreaterThan(box.baseline.right);
      expect(box.current.right).toBeLessThanOrEqual(718);
      expect(Math.max(box.baseline.height, box.current.height)).toBeLessThan(610);
      expect(box.area.x - box.current.x).toBeCloseTo(40 * scale, 0);
      expect(box.area.y - box.current.y).toBeCloseTo(100 * scale, 0);
      await context.close();
    });

    it.each([
      ['narrower', 600, 700, 390, 700], ['wider', 390, 700, 600, 700], ['shorter', 390, 900, 390, 300], ['taller', 390, 300, 390, 900], ['both', 600, 300, 390, 900],
    ])('are at one scale with the ring on the change: %s', async (_name, oldWidth, oldHeight, width, height) => {
      const widest = Math.max(oldWidth, width);
      for (const [screen, tall] of [[1280, 800], [390, 844]] as const) {
        await open([shot('/a', 390, { baselineImage: picture(oldWidth, oldHeight), currentImage: picture(width, height), diffImage: picture(widest, Math.max(oldHeight, height)), clusters: [area] })], screen, tall);
        for (const mode of ['swipe', 'onion', 'flip']) {
          await page.locator(`.view-mode-btn[data-view-mode="${mode}"]:visible`).click();
          await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.pane-baseline img, .pane-current img')].every((img) => img.complete || !img.offsetParent));
          const box = await page.evaluate(() => {
            const of = (name: string): { x: number; y: number; width: number; height: number } => document.querySelector(name)!.getBoundingClientRect().toJSON();
            return { baseline: of('.pane-baseline img'), current: of('.pane-current img'), area: of('.pane-current .area'), frame: of('.pane-current .frame'), seam: of('.seam'), stage: of('.stage') };
          });
          const scale = box.current.width / width;
          const at = `${mode} at ${screen}`;
          expect(box.area.x - box.current.x, at).toBeCloseTo(40 * scale, 0);
          expect(box.area.width, at).toBeCloseTo(100 * scale, 0);
          expect(box.area.y - box.current.y, at).toBeCloseTo(100 * scale, 0);
          expect(box.area.height, at).toBeCloseTo(60 * scale, 0);
          expect(box.current.height / height, at).toBeCloseTo(scale, 2);
          expect(box.frame.x + box.frame.width, at).toBeLessThanOrEqual(box.stage.x + box.stage.width);
          if (mode === 'flip') continue;
          expect(box.baseline.width / oldWidth, at).toBeCloseTo(scale, 2);
          expect(box.baseline.x, at).toBeCloseTo(box.current.x, 0);
          expect(box.baseline.y, at).toBeCloseTo(box.current.y, 0);
          if (mode === 'onion') continue;
          // The seam goes through the change, and along the taller version.
          expect(box.seam.x + box.seam.width / 2, at).toBeCloseTo(box.current.x + 90 * scale, 0);
          expect(box.seam.height, at).toBeGreaterThanOrEqual(Math.max(box.baseline.height, box.current.height) - 1);
        }
        await context.close();
      }
    }, 60_000);
  });
});
