/**
 * Builds the sample material on frontguard.dev from one real Frontguard run.
 *
 *   npm run build:cli                        # once, from the repo root
 *   npm run build:sample --workspace=apps/web
 *
 * 1. Serves the approved shop and saves its screenshots as baselines.
 * 2. Serves the changed shop at the same address and compares it.
 * 3. Publishes that report as public/sample-report/.
 * 4. Writes the terminal output and a list of the shots to src/lib/sample-run.ts, and the pictures to
 *    src/assets/sample/. Each shot also gets a small frame for the film strip.
 * 5. Draws public/og-image.png from share-image.html with those pictures.
 *
 * Nothing it writes is drawn by hand. When the CLI's output or its report changes, run it again.
 */
import { spawn } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { shopServer } from './shop/server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const web = join(here, '..');
const repo = join(web, '../..');
const cliPackage = join(repo, 'packages/cli');
const { chromium } = createRequire(join(cliPackage, 'package.json'))('playwright');

const port = Number(process.env.PORT ?? 3000);
const baseUrl = `http://localhost:${port}`;

const config = (routes) => `export default {
  version: 1,
  baseUrl: '${baseUrl}',
  routes: [${routes.map((route) => `'${route}'`).join(', ')}],
  viewports: [390, 1280],
  ignore: [
    {
      selector: '.now',
      description: 'Now spinning feed',
    },
  ],
};
`;

function serve(version) {
  const server = shopServer(version);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, 'localhost', () => resolve(server));
  });
}

const stop = (server) => new Promise((resolve) => {
  server.close(resolve);
  server.closeAllConnections();
});

/** Runs a command and returns what it printed on stdout. */
function run(command, args, { cwd, expected = 0 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, CI: '', FORCE_COLOR: '1', DO_NOT_TRACK: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (data) => { out += data; });
    child.stderr.on('data', (data) => { err += data; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === expected) resolve(out);
      else reject(new Error(`${command} ${args.join(' ')} exited ${code}, expected ${expected}\n${out}\n${err}`));
    });
  });
}

const TONES = { 31: 'red', 32: 'green', 33: 'yellow', 34: 'blue', 36: 'cyan' };

/** Turns coloured terminal output into lines of [text, style] pieces. */
function terminalLines(output) {
  return output.replace(/^\n+|\s+$/g, '').split('\n').map((line) => {
    const pieces = [];
    let tone;
    let bold = false;
    let dim = false;
    for (const part of line.split(/(\u001b\[[0-9;]*m)/)) {
      const code = /^\u001b\[([0-9;]*)m$/.exec(part)?.[1];
      if (code === undefined) {
        const style = [tone, bold && 'bold', dim && 'dim'].filter(Boolean).join(' ');
        if (part) pieces.push(style ? [part, style] : [part]);
      } else if (code === '1') bold = true;
      else if (code === '2') dim = true;
      else if (code === '22') { bold = false; dim = false; }
      else if (code === '39') tone = undefined;
      else if (code === '0' || code === '') { tone = undefined; bold = false; dim = false; }
      else tone = TONES[code];
    }
    return pieces;
  });
}

/** Re-encodes a PNG as WebP in the browser that is already open. `crop` keeps the top, scaled to a width. */
async function writeWebp(browser, png, file, crop) {
  const page = await browser.newPage();
  const data = await page.evaluate(async ([source, frame]) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement('canvas');
    const height = frame ? Math.min(image.naturalHeight, image.naturalWidth / frame.ratio) : image.naturalHeight;
    canvas.width = frame?.width ?? image.naturalWidth;
    canvas.height = frame ? Math.round(frame.width / frame.ratio) : height;
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    const from = Math.min(frame?.from ?? 0, image.naturalHeight - height);
    context.drawImage(image, 0, from, image.naturalWidth, height, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/webp', frame ? 0.82 : 0.9);
  }, [`data:image/png;base64,${png.toString('base64')}`, crop]);
  await page.close();
  writeFileSync(file, Buffer.from(data.split(',')[1], 'base64'));
}

async function capture(browser, url, { width, height, scale, fullPage = false, settle = 0 }) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale, reducedMotion: 'reduce' });
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(settle);
  const png = await page.screenshot({ fullPage });
  await page.close();
  return png;
}

/**
 * The report as the CLI wrote it, with three differences: its script moves to a file because the
 * site's security policy blocks inline scripts, a line at the top says it is a sample, and search
 * engines are told to skip it.
 */
function publishReport(from) {
  const to = join(web, 'public/sample-report');
  mkdirSync(join(to, 'images'), { recursive: true });

  const html = readFileSync(join(from, 'report.html'), 'utf8');
  const font = /url\(data:font\/woff2;base64,([^)]+)\)/.exec(html);
  writeFileSync(join(to, 'archivo.woff2'), Buffer.from(font[1], 'base64'));
  const script = /<script>([\s\S]*?)<\/script>/.exec(html);
  if (!script) throw new Error('The report no longer has one inline script. Update publishReport().');
  const banner = '<section class="notice" aria-label="About this report"><strong>Sample report</strong> for a made-up record shop. '
    + '<a href="/docs/quick-start">Set it up for your app</a></section>';
  const page = html
    .replace(script[0], () => '<script src="/sample-report/report.js"></script>')
    // The site's security policy does not allow fonts inside a page either.
    .replace(font[0], 'url(/sample-report/archivo.woff2)')
    .replace('<title>', '<meta name="robots" content="noindex">\n<link rel="icon" href="/favicon.svg" type="image/svg+xml">\n<title>Sample report: ')
    .replace(/<body[^>]*>/, (body) => `${body}\n${banner}`);
  writeFileSync(join(to, 'index.html'), page);
  const source = '// Written by apps/web/sample/build.mjs. The source is packages/cli/src/report/assets/report.client.js.';
  writeFileSync(join(to, 'report.js'), `${source}\n${script[1].trim()}\n`);

  const images = readdirSync(join(from, 'images'));
  for (const image of images) copyFileSync(join(from, 'images', image), join(to, 'images', image));
  const stale = readdirSync(join(to, 'images')).filter((image) => !images.includes(image));
  if (stale.length > 0) console.warn(`Not part of this run, delete by hand: ${stale.join(', ')}`);
}

/** How a frame of film is cropped: a phone is a bit taller than its picture shows, a desktop is 16:10. */
const FRAMES = { 390: { width: 156, ratio: 0.6 }, 1280: { width: 416, ratio: 1.6 } };

/** Every shot of the run, as the report has it, plus a small picture of each for the film strip. */
async function sampleShots(browser, report, approved) {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(join(report, 'report.html')).href);
  const found = await page.$$eval('.shot', (nodes) => nodes.map((node) => {
    const area = node.querySelector('.pane-current .area')?.dataset;
    const [x, y] = area?.at.split(',').map(Number) ?? [];
    const [width, height] = area?.size.split('×').map(Number) ?? [];
    return {
      id: node.id,
      route: node.dataset.route,
      viewport: parseInt(node.dataset.label.split(' at ').at(-1), 10),
      status: node.dataset.status,
      ...(area ? { percent: parseFloat(node.dataset.summary).toFixed(2), selector: area.selector, area: { x, y, width, height } } : {}),
    };
  }));
  await page.close();
  const images = readdirSync(join(report, 'images'));
  const approvedImages = readdirSync(approved);
  const shots = [];
  // The report lists regressions first. The strip follows the config.
  for (const { id, ...shot } of found.sort((a, b) => parseInt(a.id, 10) - parseInt(b.id, 10) || a.viewport - b.viewport)) {
    const name = shot.route.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '') || 'home';
    const file = `${id}_current.png`;
    if (!images.includes(file)) {
      // The report keeps no picture of a page that matches, so show the approved one: they are the same.
      const same = shot.status === 'pass' && approvedImages.find((image) => image.replace(/^\d+/, '') === file.replace(/^\d+/, ''));
      if (same) copyFileSync(join(approved, same), join(report, 'images', file));
    }
    if (!existsSync(join(report, 'images', file))) throw new Error(`No screenshot of ${shot.route} at ${shot.viewport} px in the report`);
    const png = readFileSync(join(report, 'images', file));
    const height = png.readUInt32BE(20);
    const { width, ratio } = FRAMES[shot.viewport];
    const shown = shot.viewport / ratio;
    // Start a frame where its change can be seen.
    const from = shot.area ? Math.round(Math.max(0, Math.min(height - shown, shot.area.y + shot.area.height + 60 - shown))) : 0;
    await writeWebp(browser, png, join(assets, `frame-${name}-${shot.viewport}.webp`), { width, ratio, from });
    shots.push({ ...shot, name, height, image: `/sample-report/images/${file}`, ...(shot.area ? { from } : {}) });
  }
  return shots;
}

/** What chat apps and social networks show for a link to the site. */
async function writeShareImage(browser) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.goto(pathToFileURL(join(here, 'share-image.html')).href, { waitUntil: 'load' });
  const hasFont = await page.evaluate(async () => (await document.fonts.load('700 82px Archivo')).length > 0);
  if (!hasFont) throw new Error('Could not load Archivo, so public/og-image.png was left as it is.');
  await page.screenshot({ path: join(web, 'public/og-image.png') });
  await page.close();
}

function writeSampleRun({ lines, config: sampleConfig, version, shots }) {
  const text = lines.map((line) => line.map(([part]) => part).join(''));
  const at = text.findIndex((line) => line.trim() === '/checkout @ 390px');
  const change = /([\d.]+)% of pixels changed \(limit ([\d.]+)%\)/.exec(text[at + 1] ?? '');
  const selector = text.slice(at).find((line) => /px at \(/.test(line))?.trim().split(' ')[0];
  if (!change || !selector) throw new Error('The checkout change is missing from the terminal output.');

  const quote = (value) => `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
  const template = (value) => `\`${value.replaceAll('\\', '\\\\').replaceAll('`', '\\`').replaceAll('${', '\\${')}\``;
  writeFileSync(join(web, 'src/lib/sample-run.ts'), `// Written by sample/build.mjs from a real run of the CLI. Do not edit by hand.

/** The CLI version that made this run. */
export const SAMPLE_VERSION = ${quote(version)}

/** The sample shop's frontguard.config.ts when its baselines were saved. */
export const SAMPLE_CONFIG = ${template(sampleConfig.trimEnd())}

/** A piece of terminal text, and how the CLI styled it. */
export type TerminalPiece = readonly [text: string, style?: string]

/** What \`frontguard run\` printed for the sample shop. */
export const SAMPLE_RUN: ReadonlyArray<ReadonlyArray<TerminalPiece>> = [
${lines.map((line) => `  [${line.map(([part, style]) => `[${quote(part)}${style ? `, ${quote(style)}` : ''}]`).join(', ')}],`).join('\n')}
]

/** The checkout page at 390 px, from the same output. */
export const SAMPLE_CHANGE = {
  route: '/checkout',
  selector: ${quote(selector)},
  percent: ${quote(change[1])},
  limit: ${quote(change[2])},
} as const

export type SampleShot = {
  route: string
  /** What its pictures are called. */
  name: string
  viewport: number
  /** Height of the screenshot in pixels. */
  height: number
  /** The screenshot this run took. */
  image: string
  status: 'pass' | 'regression' | 'new'
  percent?: string
  selector?: string
  area?: { x: number; y: number; width: number; height: number }
  /** Where its frame on the film strip starts, in pixels from the top of the page. */
  from?: number
}

/** Every shot of the run, in the order of the config. */
export const SAMPLE_SHOTS: readonly SampleShot[] = ${JSON.stringify(shots, null, 2)}
`);
}

const cli = [join(cliPackage, 'dist/cli/index.js'), '--no-telemetry'];
const work = mkdtempSync(join(tmpdir(), 'frontguard-sample-'));
const git = (...args) => run('git', ['-c', 'user.name=Sample', '-c', 'user.email=sample@example.com', ...args], { cwd: work });
const assets = join(web, 'src/assets/sample');
mkdirSync(assets, { recursive: true });

await git('init', '-q', '-b', 'main');
await git('config', 'user.name', 'Sample');
await git('config', 'user.email', 'sample@example.com');
writeFileSync(join(work, 'package.json'), '{ "name": "lantern-st-records", "private": true }\n');
const firstConfig = config(['/', '/checkout', '/delivery']);
writeFileSync(join(work, 'frontguard.config.ts'), firstConfig);
await git('add', '-A');
await git('commit', '-qm', 'Shop');
// The report names the remote that the baselines are shared on.
const remote = mkdtempSync(join(tmpdir(), 'frontguard-sample-remote-'));
await run('git', ['init', '-q', '--bare'], { cwd: remote });
await git('remote', 'add', 'origin', remote);
await git('push', '-qu', 'origin', 'main');

const browser = await chromium.launch();
try {
  let shop = await serve('before');
  await run(process.execPath, [...cli, 'update-baselines', '--confirm-baselines'], { cwd: work });
  await git('push', '-q', 'origin', 'frontguard-baselines');
  const saved = join(work, 'frontguard-report/images');
  for (const [route, name] of [['_root', 'home'], ['checkout', 'checkout'], ['delivery', 'delivery']]) {
    const file = readdirSync(saved).find((image) => image.includes(`_${route}_390_`));
    await writeWebp(browser, readFileSync(join(saved, file)), join(assets, `baseline-${name}.webp`));
  }
  const approved = join(work, 'approved');
  cpSync(saved, approved, { recursive: true });
  const phone = { width: 390, height: 844, scale: 2, fullPage: true };
  await writeWebp(browser, await capture(browser, `${baseUrl}/checkout`, phone), join(assets, 'checkout-approved.webp'));
  await stop(shop);

  shop = await serve('after');
  writeFileSync(join(work, 'frontguard.config.ts'), config(['/', '/checkout', '/delivery', '/gift-cards']));
  const output = await run(process.execPath, [...cli, 'run'], { cwd: work, expected: 1 });
  await writeWebp(browser, await capture(browser, `${baseUrl}/checkout`, phone), join(assets, 'checkout-changed.webp'));
  await stop(shop);

  const report = join(work, 'frontguard-report');
  const version = readFileSync(join(repo, 'VERSION'), 'utf8').trim();
  const shots = await sampleShots(browser, report, approved);
  writeSampleRun({ lines: terminalLines(output), config: firstConfig, version, shots });
  publishReport(report);
  const reportUrl = pathToFileURL(join(report, 'report.html')).href;
  // The report dims the page for a moment to point at the first change, so give it time to settle.
  await Promise.all([['report', 1280, 800], ['report-phone', 390, 760]].map(async ([name, width, height]) => {
    const png = await capture(browser, reportUrl, { width, height, scale: 2, settle: 2500 });
    await writeWebp(browser, png, join(assets, `${name}.webp`));
  }));
  await writeShareImage(browser);
} finally {
  await browser.close();
}
console.log(`Sample updated from ${relative(process.cwd(), work) || work}`);
