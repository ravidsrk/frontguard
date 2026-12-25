import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../packages/cli/src/core/config.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const verifiedCliVersion = '0.2.2';
/** The launch texts describe the coming release, and say that they wait for it. */
const launchVersion = read('VERSION').trim();
const markdownPaths = [
  'apps/demo/README.md',
  'demo/README.md',
  'docs/launch/devto-article.md',
  'docs/launch/reddit-posts.md',
  'packages/playwright/README.md',
] as const;

interface CodeBlock {
  code: string;
  file: string;
  line: number;
}

function read(relativePath: string): string {
  return readFileSync(resolve(repoRoot, relativePath), 'utf8');
}

function codeBlocks(languages: readonly string[]): CodeBlock[] {
  const languagePattern = languages.join('|');
  const fence = '```';
  const pattern = new RegExp(
    `${fence}(?:${languagePattern})\\r?\\n([\\s\\S]*?)${fence}`,
    'g',
  );
  const blocks: CodeBlock[] = [];

  for (const file of markdownPaths) {
    const contents = read(file);
    for (const match of contents.matchAll(pattern)) {
      blocks.push({
        code: match[1],
        file,
        line: contents.slice(0, match.index).split('\n').length,
      });
    }
  }

  return blocks;
}

/** What the compiler says about each block. One program has them all, so the libraries are read once. */
function compileTypeScript(blocks: readonly CodeBlock[]): (readonly ts.Diagnostic[])[] {
  const code = new Map(blocks.map((block, index) => [resolve(repoRoot, `__launch_example_${index}.ts`), block.code]));
  const options: ts.CompilerOptions = {
    baseUrl: repoRoot,
    esModuleInterop: true,
    ignoreDeprecations: '6.0',
    module: ts.ModuleKind.ESNext,
    // Two examples can use one name, also when they import nothing.
    moduleDetection: ts.ModuleDetectionKind.Force,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    paths: {
      '@frontguard/playwright': ['packages/playwright/src/index.ts'],
    },
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    types: ['node'],
  };
  const host = ts.createCompilerHost(options);
  const defaultFileExists = host.fileExists.bind(host);
  const defaultReadFile = host.readFile.bind(host);
  host.fileExists = (fileName) => code.has(resolve(fileName)) || defaultFileExists(fileName);
  // The compiler reads its sources through this too.
  host.readFile = (fileName) => code.get(resolve(fileName)) ?? defaultReadFile(fileName);

  const program = ts.createProgram([...code.keys()], options, host);
  const general = [...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()];
  return [...code.keys()].map((path) => {
    const source = program.getSourceFile(path)!;
    return [...general, ...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
  });
}

function formatDiagnostics(diagnostics: readonly ts.Diagnostic[]): string {
  return ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: (fileName) => fileName,
    getCurrentDirectory: () => repoRoot,
    getNewLine: () => '\n',
  });
}

function workflowRunScripts(workflow: string): string[] {
  const lines = workflow.split('\n');
  const scripts: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^ {8}run:\s*(.*)$/);
    if (!match) continue;

    if (match[1] !== '|') {
      scripts.push(match[1]);
      continue;
    }

    const block: string[] = [];
    for (index += 1; index < lines.length; index += 1) {
      const line = lines[index];
      if (line === '') {
        block.push('');
        continue;
      }
      if (!line.startsWith('          ')) {
        index -= 1;
        break;
      }
      block.push(line.slice(10));
    }
    scripts.push(block.join('\n'));
  }

  return scripts;
}

describe('copy-ready launch examples', () => {
  it('uses only the exported visualTest API and asserts every result', () => {
    // These pin 0.2.2, which has no expectVisual.
    const pinnedCopy = markdownPaths
      .filter((file) => file !== 'packages/playwright/README.md')
      .map(read)
      .join('\n');
    expect(pinnedCopy).not.toContain('expectVisual');

    let visualTestCalls = 0;
    for (const block of codeBlocks(['ts', 'typescript'])) {
      const source = ts.createSourceFile(block.file, block.code, ts.ScriptTarget.ES2022, true);
      const visit = (node: ts.Node): void => {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'visualTest'
        ) {
          visualTestCalls += 1;
          let ancestor: ts.Node | undefined = node.parent;
          while (ancestor && !ts.isVariableDeclaration(ancestor)) ancestor = ancestor.parent;
          expect(ancestor, `${block.file}:${block.line} must assign visualTest's result`).toBeDefined();
          expect(ts.isVariableDeclaration(ancestor!) && ts.isIdentifier(ancestor!.name)).toBe(true);
          const resultName = (ancestor as ts.VariableDeclaration).name.getText(source);
          const assertion = new RegExp(
            `expect\\(\\s*${resultName}\\.passed\\s*\\)\\.toBe\\(\\s*true\\s*\\)`,
          );
          expect(block.code, `${block.file}:${block.line} must assert ${resultName}.passed`).toMatch(
            assertion,
          );
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }

    expect(visualTestCalls).toBeGreaterThanOrEqual(9);
  });

  it('type-checks every TypeScript example against the workspace API', () => {
    const blocks = codeBlocks(['ts', 'typescript']);
    expect(blocks.length).toBeGreaterThan(0);

    const diagnostics = compileTypeScript(blocks);
    blocks.forEach((block, index) => {
      expect(
        formatDiagnostics(diagnostics[index]!),
        `${block.file}:${block.line} must compile`,
      ).toBe('');
    });
    // Reads the sources of the plugin and the types of Node, which takes some seconds.
  }, 120_000);

  it('syntax-checks every copy-ready shell example', () => {
    const blocks = codeBlocks(['bash', 'sh', 'shell']);
    expect(blocks.length).toBeGreaterThan(0);

    for (const block of blocks) {
      const result = spawnSync('bash', ['-n'], { encoding: 'utf8', input: block.code });
      expect(result.status, `${block.file}:${block.line}\n${result.stderr}`).toBe(0);
    }
  });

  it('pins every copy-ready Frontguard CLI command to the release it is about', () => {
    const workflow = read('.github/workflows/frontguard-example.yml');
    const commands = (contents: string): string[] => contents.split('\n').filter((line) => /\bfrontguard run\b/.test(line));
    const isLaunch = (file: string): boolean => file.startsWith('docs/launch/');
    const launchLines = markdownPaths.filter(isLaunch).flatMap((file) => commands(read(file)));
    const otherLines = [...markdownPaths.filter((file) => !isLaunch(file)).map(read), workflow].flatMap(commands);
    const commandLines = [...launchLines, ...otherLines];

    expect(launchLines.length).toBeGreaterThan(0);
    expect(otherLines.length).toBeGreaterThan(0);
    for (const line of launchLines) expect(line).toContain(`@frontguard/cli@${launchVersion}`);
    for (const line of otherLines) expect(line).toContain(`@frontguard/cli@${verifiedCliVersion}`);
    for (const file of markdownPaths.filter(isLaunch)) expect(read(file)).toContain(`Post this after ${launchVersion} is on npm`);
    expect(commandLines.join('\n')).not.toMatch(/\bnpx\s+(?:-p\s+\S+\s+)?frontguard\b/);
  });
});

describe('repository-only example workflow', () => {
  const workflow = read('.github/workflows/frontguard-example.yml');

  it('uses syntactically valid shell for every run step', () => {
    const scripts = workflowRunScripts(workflow);
    expect(scripts.length).toBeGreaterThanOrEqual(7);

    for (const script of scripts) {
      const githubExpressionsRemoved = script.replace(/\$\{\{.*?\}\}/g, 'false');
      const result = spawnSync('bash', ['-n'], {
        encoding: 'utf8',
        input: githubExpressionsRemoved,
      });
      expect(result.status, `${script}\n${result.stderr}`).toBe(0);
    }
  });

  it('starts an actual workspace script rather than a missing root dev script', () => {
    const rootPackage = JSON.parse(read('package.json')) as {
      scripts: Record<string, string>;
      workspaces: string[];
    };
    const demoPackage = JSON.parse(read('apps/demo/package.json')) as {
      scripts: Record<string, string>;
    };

    expect(rootPackage.scripts.dev).toBeUndefined();
    expect(rootPackage.workspaces).toContain('apps/*');
    expect(demoPackage.scripts.dev).toBe('next dev');
    expect(workflow).toContain('npm run dev --workspace=apps/demo');
    expect(workflow).not.toMatch(/npm run dev\s*&/);
    expect(workflow).not.toContain('npx wait-on');
  });

  it('persists reviewed baselines and proves an opt-in regression', () => {
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).not.toMatch(/^\s*pull_request:/m);
    expect(workflow).toContain('update_baselines:');
    expect(workflow).toContain('negative_control:');
    expect(workflow).toContain('git fetch origin refs/heads/frontguard-baselines');
    expect(workflow).toContain('--update-baselines');
    expect(workflow).toContain('git push origin frontguard-baselines:frontguard-baselines');
    expect(workflow).toContain('FRONTGUARD_DEMO_NEGATIVE_CONTROL=');
    expect(workflow).toContain("inputs.negative_control == true");
    expect(workflow).not.toContain('v3.2.2-node20');
    expect(workflow).toContain('actions/upload-artifact@v7');
    expect(workflow).toContain("github.server_url == 'https://github.com'");
    expect(workflow).toContain('Negative control expected exit 1');
    expect(workflow).toContain('.summary.regressions > 0');
    expect(workflow).toContain(
      'echo "Negative control detected the injected regression."\n            exit "$RUN_EXIT"',
    );
  });

  it('runs the pinned CLI directly without claiming Action acceptance', () => {
    const pins = [...workflow.matchAll(/@frontguard\/cli@(\d+\.\d+\.\d+)/g)].map(
      (match) => match[1],
    );
    expect(pins.length).toBeGreaterThanOrEqual(3);
    expect(new Set(pins)).toEqual(new Set([verifiedCliVersion]));
    expect(workflow).toContain(
      'npm exec --yes --package="playwright@1.61.0" -- playwright install --with-deps chromium',
    );
    expect(workflow).not.toMatch(/uses:\s*[^\n]*frontguard/i);
    expect(workflow).toContain('does not invoke, validate, or claim acceptance');
    expect(existsSync(resolve(repoRoot, 'apps/demo/frontguard.config.ts'))).toBe(true);
  });

  it('loads the workflow config through the real CLI schema', async () => {
    const config = await loadConfig(resolve(repoRoot, 'apps/demo/frontguard.config.ts'));
    expect(config).toMatchObject({
      baseUrl: 'http://127.0.0.1:3000',
      browsers: ['chromium'],
      routes: [{ path: '/' }, { path: '/pricing' }, { path: '/about' }],
      version: 1,
      viewports: [375, 1440],
    });
    expect(config.ai).toBeUndefined();
  });
});

describe('README Quick Start stranger path', () => {
  it.each(['README.md', 'packages/cli/README.md'])(
    '%s tells the user to commit before capturing baselines',
    (file) => {
      expect(read(file)).toContain(
        'git add frontguard.config.ts .gitignore && git commit -m "Add Frontguard"',
      );
      expect(read(file)).not.toContain('git add -A');
    },
  );
});

describe('pre-release demo evidence gate', () => {
  it('contains no fake terminal runner or placeholder screenshot', () => {
    expect(existsSync(resolve(repoRoot, 'demo/frontguard-demo.tape'))).toBe(false);
    expect(existsSync(resolve(repoRoot, 'demo/scripts/fg-demo'))).toBe(false);
    expect(existsSync(resolve(repoRoot, 'apps/demo/public/screenshot.png'))).toBe(false);

    const fixtureSource = read('demo/frontguard-demo.svg');
    expect(fixtureSource).toContain('PRE-RELEASE FIXTURE');
    expect(fixtureSource).toContain('illustrative, not executable proof');

    const fixture = readFileSync(resolve(repoRoot, 'demo/frontguard-demo.gif'));
    expect(fixture.subarray(0, 6).toString('ascii')).toMatch(/^GIF8[79]a$/);
    expect(fixture.includes(Buffer.from('FRONTGUARD_PRE_RELEASE_FIXTURE'))).toBe(true);
  });

  it('keeps the negative control disabled unless the workflow opts in', () => {
    const layout = read('apps/demo/app/layout.tsx');
    expect(layout).toContain("process.env.FRONTGUARD_DEMO_NEGATIVE_CONTROL === '1'");
    expect(layout).toContain("transform: 'translateX(160px)'");
  });
});
