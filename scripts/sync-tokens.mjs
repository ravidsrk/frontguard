/**
 * Copies branding/tokens.css into every stylesheet that uses it, between two marker comments.
 *
 *   npm run sync:tokens          write the copies
 *   npm run check:tokens         fail when a copy is out of date, or a color is set anywhere else
 *
 * The site, the HTML report and the cloud dashboard are served separately, so none of them can load
 * the file from the others.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const START = '/* tokens: copied from branding/tokens.css by scripts/sync-tokens.mjs. Do not edit here. */';
const END = '/* end of tokens */';

/** The typeface, for the dashboard. A Worker has no files to serve, so it is part of the code. */
const FONT = 'packages/cli/src/report/assets/archivo.woff2';
const FONT_MODULE = 'packages/cloud-api/src/dashboard/font.ts';

/** Stylesheets with a copy. A color belongs in tokens.css, not in the rest of these files. */
export const TARGETS = [
  'apps/web/src/styles.css',
  'packages/cli/src/report/assets/report.css',
  'apps/web/public/404.html',
  'packages/cloud-api/src/dashboard/styles.ts',
];

const COLOR = /#[0-9a-f]{3,8}\b(?![^{}]*\{)|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/gi;
/** Padding, margins and gaps come from the scale. Hairlines and nudges up to 3px may be plain. */
const SPACING = /(?:^|[\s;{])((?:padding|margin|gap|row-gap|column-gap)(?:-[a-z]+)*:\s*[^;}]*?(?<![\w.-])-?(?:[4-9]|\d\d+)(?:\.\d+)?px[^;}]*)/g;

export function parts(css, file) {
  const from = css.indexOf(START);
  const to = css.indexOf(END);
  if (from < 0 || to < from) throw new Error(`${file} has no token markers`);
  return [css.slice(0, from), css.slice(to + END.length)];
}

/** Colors and spacing written by hand outside the token block. */
export function strays(css) {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
  const found = [];
  for (const pattern of [COLOR, SPACING]) {
    for (const match of code.matchAll(pattern)) {
      found.push(`${(match[1] ?? match[0]).trim()} (line ${code.slice(0, match.index).split('\n').length})`);
    }
  }
  return found;
}

function main(check) {
  const tokens = readFileSync(join(root, 'branding/tokens.css'), 'utf8').trim();
  const problems = [];
  for (const file of TARGETS) {
    const css = readFileSync(join(root, file), 'utf8');
    const [before, after] = parts(css, file);
    const next = `${before}${START}\n${tokens}\n${END}${after}`;
    if (next !== css) {
      if (check) problems.push(`${file} is out of date. Run: npm run sync:tokens`);
      else {
        writeFileSync(join(root, file), next);
        console.log(`Updated ${file}`);
      }
    }
    // Keep line numbers true to the file.
    const blank = next.slice(before.length, next.length - after.length).replace(/[^\n]/g, '');
    for (const stray of strays(before + blank + after)) problems.push(`${file}: use a token instead of ${stray}`);
  }
  const font = `/** ${FONT} in base64, written by scripts/sync-tokens.mjs. Do not edit. */
export const ARCHIVO_WOFF2 =
  '${readFileSync(join(root, FONT)).toString('base64')}';
`;
  if (!existsSync(join(root, FONT_MODULE)) || readFileSync(join(root, FONT_MODULE), 'utf8') !== font) {
    if (check) problems.push(`${FONT_MODULE} is out of date. Run: npm run sync:tokens`);
    else {
      writeFileSync(join(root, FONT_MODULE), font);
      console.log(`Updated ${FONT_MODULE}`);
    }
  }
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    process.exitCode = 1;
  } else if (check) console.log(`Design tokens are in sync in ${TARGETS.length} files.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.includes('--check'));
