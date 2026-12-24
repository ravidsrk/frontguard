/**
 * A Node script that runs in the sandbox, not here. In its own file, because
 * scripts/sync-version.ts looks for file reads in daytona-runner.ts.
 *
 * @module mask-script
 */

/**
 * Paints the same grey over a baseline that the CLI lays over the page. Otherwise a
 * region ignored after its baseline was taken would always count as changed.
 */
export const MASK_SCRIPT = `
const { readFileSync, writeFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { PNG } = createRequire(process.argv[2] + '/@frontguard/cli/package.json')('pngjs');
for (const { file, rects } of JSON.parse(readFileSync('masks.json', 'utf8'))) {
  const png = PNG.sync.read(readFileSync(file));
  for (const r of rects) {
    for (let y = Math.max(0, r.y); y < Math.min(png.height, r.y + r.height); y++) {
      const start = (y * png.width + Math.max(0, r.x)) * 4;
      const end = (y * png.width + Math.min(png.width, r.x + r.width)) * 4;
      for (let i = start; i < end; i += 4) png.data.set([128, 128, 128, 255], i);
    }
  }
  writeFileSync(file, PNG.sync.write(png));
}
`;
