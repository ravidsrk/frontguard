import { copyFileSync, cpSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Options } from 'tsup';

const packageDir = dirname(fileURLToPath(import.meta.url));

/**
 * Files the CLI reads at runtime instead of bundling: the overflow probe and
 * the HTML report's stylesheet and script.
 *
 * `tsup --watch` does not run the package.json `cp`. The first entry also
 * wipes `dist/`, so a fresh watch would drop these files: overflow reports
 * would silently disappear and the HTML report would lose its styles. Copy
 * after every esbuild pass.
 */
function copyRuntimeFiles(): NonNullable<Options['esbuildPlugins']>[number] {
  return {
    name: 'copy-runtime-files',
    setup(build) {
      build.onEnd(() => {
        const dest = join(packageDir, 'dist');
        mkdirSync(dest, { recursive: true });
        copyFileSync(join(packageDir, 'src/render/overflow-probe.js'), join(dest, 'overflow-probe.js'));
        cpSync(join(packageDir, 'src/report/assets'), join(dest, 'report-assets'), { recursive: true });
      });
    },
  };
}

const pkg = createRequire(import.meta.url)('./package.json') as {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

// Optional peer modules that the CLI imports lazily (inside try/catch) but
// intentionally does NOT declare in package.json — consumers install them only
// when they use the corresponding feature. They must be external so esbuild
// doesn't inline their (large) dependency trees; e.g. @aws-sdk/client-s3 pulls
// in the entire @smithy/* + fast-xml-parser tree (~1.4MB) for R2/S3 uploads.
const OPTIONAL_PEERS = ['@aws-sdk/client-s3'];

// As a published package, runtime deps are declared in package.json and resolved
// from node_modules at install time — they must NOT be inlined by the bundler.
// Externalizing all of them keeps dist/index.js (the library entry) thin and lets
// native/optional addons (better-sqlite3, playwright, @daytona/sdk) load at runtime.
const EXTERNAL = [
  ...Object.keys(pkg.dependencies ?? {}),
  ...Object.keys(pkg.optionalDependencies ?? {}),
  ...Object.keys(pkg.peerDependencies ?? {}),
  ...OPTIONAL_PEERS,
];

export default defineConfig([
  // CLI entry — gets shebang for bin
  {
    entry: {
      'cli/index': 'src/cli/index.ts',
      'cli/review-command': 'src/cli/review-command.ts',
      'cli/prune-baselines': 'src/cli/prune-baselines.ts',
      'cli/guide': 'src/cli/guide.ts',
      'cli/init': 'src/cli/init.ts',
      'cli/doctor': 'src/cli/doctor.ts',
    },
    format: ['esm'],
    target: 'node18',
    dts: true,
    clean: true,
    splitting: false,
    sourcemap: true,
    external: EXTERNAL,
    banner: { js: '#!/usr/bin/env node' },
    esbuildPlugins: [copyRuntimeFiles()],
    esbuildOptions(options) {
      options.minifyWhitespace = true;
      options.minifySyntax = true;
    },
  },
  // frontguard-render — thin renderer bin (imported by ./bin/frontguard-render
  // and shelled to by sandbox/daytona.ts inside the Daytona snapshot).
  {
    entry: { 'cli/render': 'src/cli/render.ts' },
    format: ['esm'],
    target: 'node18',
    dts: true,
    clean: false,
    splitting: false,
    sourcemap: true,
    external: EXTERNAL,
    esbuildPlugins: [copyRuntimeFiles()],
  },
  // Library entries — no shebang
  {
    entry: {
      'index': 'src/core/pipeline.ts',
      'compare-worker': 'src/diff/compare-worker.ts',
      'compare-pool': 'src/diff/compare-pool.ts',
      'plugins/index': 'src/plugins/index.ts',
      'fix-stage': 'src/sandbox/fix-stage.ts',
      'smart-filter': 'src/graph/filter.ts',
      'added-page': 'src/storage/added-page.ts',
      'github-pr': 'src/report/github-pr.ts',
      'hidden-parts': 'src/render/hidden-parts.ts',
      'crawler': 'src/discovery/crawler.ts',
      'filesystem': 'src/discovery/filesystem.ts',
      'trace-export': 'src/utils/trace-export.ts',
      'preview-url': 'src/utils/preview-url.ts',
      'storybook': 'src/discovery/storybook.ts',
      'ladle': 'src/discovery/ladle.ts',
      'histoire': 'src/discovery/histoire.ts',
    },
    format: ['esm'],
    target: 'node18',
    dts: true,
    clean: false,
    splitting: false,
    sourcemap: true,
    external: EXTERNAL,
    esbuildPlugins: [copyRuntimeFiles()],
    esbuildOptions(options) {
      options.minifyWhitespace = true;
      options.minifySyntax = true;
    },
  },
  // The same types for CommonJS projects, which is what `npm init -y` makes. They load the library
  // entries above with require(), which Node.js supports for ES modules.
  {
    entry: { index: 'src/core/pipeline.ts', 'plugins/index': 'src/plugins/index.ts' },
    format: ['cjs'],
    dts: { only: true },
    clean: false,
    external: EXTERNAL,
  },
]);
