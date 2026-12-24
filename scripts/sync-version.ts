/**
 * sync-version — propagate the root VERSION file to every version-coupled location.
 *
 * VERSION is the single source of truth (release.sh validates package.json == VERSION).
 * The release version is hardcoded in several places that `changeset version` does NOT
 * touch; this keeps them all in sync. Run after bumping VERSION:
 *
 *   npm run sync-version          # write the propagated version everywhere
 *   npm run sync-version -- --check   # exit non-zero if anything is out of sync (CI/pre-commit)
 *
 * Adding a new version-coupled file? Add a target below — do not hardcode the version elsewhere.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyRequiredEdits,
  type RequiredEdit,
} from "./sync-version-core.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CHECK = process.argv.includes("--check");

const version = readFileSync(join(ROOT, "VERSION"), "utf8").trim();
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`✗ VERSION is not valid semver: "${version}"`);
  process.exit(1);
}

// Publishable packages whose package.json version tracks VERSION.
// Keep in sync with scripts/release.sh NPM_PACKAGES. Private packages are intentionally excluded
// (cloud-api, slack-app, github-app, vercel version independently).
const PUBLISHABLE_PKGS = [
  "packages/cli",
  "packages/playwright",
  "packages/mcp",
  "packages/create-frontguard-plugin",
  "integrations/netlify",
];

// Non-package.json files that hardcode the release version, with the exact pattern to rewrite.
const FILE_EDITS: Array<{ file: string; edits: RequiredEdit[] }> = [
  {
    file: "action.yml",
    edits: [
      {
        find: /FRONTGUARD_CLI_VERSION: '[^']*'/g,
        replace: `FRONTGUARD_CLI_VERSION: '${version}'`,
        label: "FRONTGUARD_CLI_VERSION",
        expected: 2,
      },
      {
        find: /packages\/cli@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g,
        replace: `packages/cli@${version}`,
        label: "sub-path comment",
        expected: 1,
      },
    ],
  },
  {
    file: "packages/cli/action.yml",
    edits: [
      {
        find: /FRONTGUARD_CLI_VERSION: '[^']*'/g,
        replace: `FRONTGUARD_CLI_VERSION: '${version}'`,
        label: "FRONTGUARD_CLI_VERSION",
        expected: 2,
      },
    ],
  },
  {
    file: "packages/cli/Dockerfile",
    edits: [
      {
        find: /@frontguard\/cli@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g,
        replace: `@frontguard/cli@${version}`,
        label: "pinned install",
        expected: 1,
      },
    ],
  },
  {
    file: "packages/cli/src/version.ts",
    edits: [
      {
        find: /CLI_VERSION = '[^']*';/g,
        replace: `CLI_VERSION = '${version}';`,
        label: "shared CLI version",
        expected: 1,
      },
    ],
  },
  // NOTE: .github/workflows/frontguard-example.yml is deliberately NOT coupled
  // to VERSION. It is a pre-release verification fixture that runs the
  // *published* CLI from npm, so it must pin a version that actually exists on
  // the registry -- VERSION leads the published line during development. Its
  // own header says to keep it manual until the release workflow has published
  // a newer package, and scripts/test/launch-examples.test.ts enforces the pin
  // against `verifiedCliVersion`. Coupling it here made those two guards
  // contradict each other and was what broke the lint job.
  {
    file: "packages/mcp/src/index.ts",
    edits: [
      {
        find: /const SERVER_VERSION = '[^']*';/g,
        replace: `const SERVER_VERSION = '${version}';`,
        label: "mcp SERVER_VERSION",
        expected: 1,
      },
    ],
  },
  {
    file: "packages/mcp/server.json",
    edits: [
      {
        find: /("version":\s*")[^"]+(")/g,
        replace: `$1${version}$2`,
        label: "MCP Registry server.json version",
        expected: 2,
      },
    ],
  },
  {
    file: "apps/web/public/.well-known/mcp.json",
    edits: [
      {
        find: /("version":\s*")[^"]+("\s*,)/g,
        replace: `$1${version}$2`,
        label: "MCP discovery manifest version",
        expected: 1,
      },
    ],
  },
  {
    file: "apps/web/public/openapi.json",
    edits: [
      {
        find: /("version":\s*")[^"]+("\s*,)/g,
        replace: `$1${version}$2`,
        label: "OpenAPI contract version",
        expected: 1,
      },
    ],
  },
  {
    file: "apps/web/src/lib/release.ts",
    edits: [
      {
        find: /SITE_VERSION: string = '[^']*'/g,
        replace: `SITE_VERSION: string = '${version}'`,
        label: "version the website describes",
        expected: 1,
      },
    ],
  },
  {
    file: "apps/web/src/lib/docs-content.ts",
    edits: [
      {
        find: /frontguard\/render:\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g,
        replace: `frontguard/render:${version}`,
        label: "local renderer tag",
        expected: 2,
      },
    ],
  },
  {
    file: "apps/web/src/routes/status.tsx",
    edits: [
      {
        find: /Source version \d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g,
        replace: `Source version ${version}`,
        label: "release candidate status",
        expected: 1,
      },
    ],
  },
  {
    file: "docs/design-extract/source/Docs.dc.html",
    edits: [
      {
        find: /frontguard\/render:\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g,
        replace: `frontguard/render:${version}`,
        label: "source mirror renderer tag",
        expected: 1,
      },
    ],
  },
  {
    file: "packages/cli/docker/docker-compose.yml",
    edits: [
      {
        find: /frontguard\/render:\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g,
        replace: `frontguard/render:${version}`,
        label: "local Compose renderer tag",
        expected: 1,
      },
    ],
  },
  {
    file: "packages/cli/README.md",
    edits: [
      {
        find: /This page describes version \d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g,
        replace: `This page describes version ${version}`,
        label: "version the README describes",
        expected: 1,
      },
    ],
  },
  {
    file: "packages/cloud-api/src/daytona-runner.ts",
    edits: [
      readFileSync(
        join(ROOT, "packages/cloud-api/src/daytona-runner.ts"),
        "utf8",
      ).includes("readFileSync(")
        ? {
            find: /const FRONTGUARD_CLI_VERSION = \([\s\S]*?\)\.version;/g,
            replace:
              readFileSync(
                join(ROOT, "packages/cloud-api/src/daytona-runner.ts"),
                "utf8",
              ).match(/const FRONTGUARD_CLI_VERSION = \([\s\S]*?\)\.version;/)?.[0] ??
              `const FRONTGUARD_CLI_VERSION = '${version}';`,
            label: "daytona-runner FRONTGUARD_CLI_VERSION",
            expected: 1,
          }
        : {
            find: /const FRONTGUARD_CLI_VERSION = '[^']*';/g,
            replace: `const FRONTGUARD_CLI_VERSION = '${version}';`,
            label: "daytona-runner FRONTGUARD_CLI_VERSION",
            expected: 1,
          },
    ],
  },
];

export const SOURCE_VERSION_FILES = FILE_EDITS.map((entry) => entry.file);

const drift: string[] = [];

function syncFile(rel: string, transform: (src: string) => string): void {
  const path = join(ROOT, rel);
  const before = readFileSync(path, "utf8");
  const after = transform(before);
  if (after === before) return;
  drift.push(rel);
  if (!CHECK) writeFileSync(path, after);
}

// Publishable package.json versions (only the top-level "version" field).
for (const pkg of PUBLISHABLE_PKGS) {
  const file = `${pkg}/package.json`;
  syncFile(file, (src) =>
    applyRequiredEdits(file, src, [
      {
        find: /("version":\s*")[^"]+(")/,
        replace: `$1${version}$2`,
        label: "package version",
        expected: 1,
      },
    ]),
  );
}

// Hardcoded version strings in source/config.
for (const { file, edits } of FILE_EDITS) {
  syncFile(file, (src) => applyRequiredEdits(file, src, edits));
}

if (CHECK) {
  if (drift.length) {
    console.error(
      `✗ ${drift.length} file(s) out of sync with VERSION (${version}):`,
    );
    for (const f of drift) console.error(`    ${f}`);
    console.error("Run: npm run sync-version");
    process.exit(1);
  }
  console.log(`✓ all version-coupled files match VERSION (${version})`);
} else {
  if (drift.length) {
    console.log(`✓ synced ${drift.length} file(s) to VERSION (${version}):`);
    for (const f of drift) console.log(`    ${f}`);
  } else {
    console.log(`✓ already in sync with VERSION (${version})`);
  }
}
