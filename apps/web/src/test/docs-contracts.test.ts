import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { resolve } from 'node:path';
import ts from 'typescript';
import { articles } from '../lib/docs-content';
import { NPM_IS_BEHIND } from '../lib/release';

// core/config.ts statically imports tsx/esm/api (which loads esbuild, incompatible
// with jsdom's cross-realm Uint8Array). configSchema itself never invokes tsImport.
vi.mock('tsx/esm/api', () => ({
  tsImport: () => {
    throw new Error('tsImport is unused during configSchema validation');
  },
}));

import { configSchema } from '../../../../packages/cli/src/core/config';
import {
  acceptBaselineInputSchema,
  getSuggestedFixInputSchema,
  inspectDiffClusterDomInputSchema,
  listHorizontalOverflowInputSchema,
  listRegressionsInputSchema,
  promoteBaselineInputSchema,
  recentRunsInputSchema,
  verifyCssPatchInputSchema,
} from '../../../../packages/mcp/src/tools/index';

const repoRoot = resolve(process.cwd(), '../..');

function articleElement(id: string) {
  const article = articles.find((value) => value.id === id);
  if (!article) throw new Error(`Missing article: ${id}`);
  const element = document.createElement('article');
  element.innerHTML = article.html;
  return element;
}

function snippets(id: string) {
  return [...articleElement(id).querySelectorAll('pre')].map((pre) => pre.textContent ?? '');
}

/** Only the code blocks whose title bar names this file. */
function snippetsOf(id: string, file: string) {
  return [...articleElement(id).querySelectorAll('figure')]
    .filter((figure) => figure.querySelector('figcaption')?.textContent === file)
    .map((figure) => figure.querySelector('pre')?.textContent ?? '');
}

/** A declared type the way the docs write it: on one line, `T[]`, and `{ x, y }` for numbers. */
function documentedType(declared: string) {
  return declared
    .replace(/\s+/g, ' ')
    .replace(/Array<(.+)>/, '$1[]')
    .replace(/; }/g, ' }')
    .replace(/;/g, ',')
    .replace(/(\w+): number\b/g, '$1');
}

describe('copyable documentation contracts', () => {
  it('typechecks the plugin and configuration recipes against the built public packages', () => {
    const examples = [
      ...['cli/configuration', 'guides/accessibility', 'guides/performance-budgets', 'guides/figma-and-text', 'guides/ai-fixes',
        'guides/custom-plugins', 'guides/create-plugin', 'integrations/storybook']
        .flatMap((id) => snippets(id).filter((text) => /export default|export function/.test(text))),
      ...['skills/frontguard/SKILL.md', 'skills/frontguard/references/setup.md'].flatMap((file) =>
        [...readFileSync(`${repoRoot}/${file}`, 'utf8').matchAll(/```(?:typescript|ts)\n([\s\S]*?)```/g)]
          .map((match) => match[1]).filter((text) => text.includes('defineConfig'))),
      ...['README.md', 'packages/cli/README.md'].flatMap((file) =>
        [...readFileSync(`${repoRoot}/${file}`, 'utf8').matchAll(/```(?:typescript|ts)\n([\s\S]*?)```/g)]
          .map((match) => match[1]).filter((text) => text.includes('createAccessibilityPlugin'))),
    ];
    const files = new Map<string, string>();
    for (const [index, example] of examples.entries()) {
      const source = ts.createSourceFile('example.ts', example, ts.ScriptTarget.Latest, true);
      const exported = source.statements.find(ts.isExportAssignment);
      // A bare exported config otherwise gets no excess-property checking.
      const code = exported && ts.isObjectLiteralExpression(exported.expression)
        ? `import type { UserFrontguardConfig as DocsConfig } from '@frontguard/cli';\n` +
          example.slice(0, exported.expression.end) + ' satisfies DocsConfig' +
          example.slice(exported.expression.end)
        : example;
      files.set(resolve(repoRoot, `__docs_contract_${index}.ts`), code);
    }
    expect(files.size).toBeGreaterThanOrEqual(9);
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      esModuleInterop: true,
      skipLibCheck: true,
      types: ['node'],
    };
    const host = ts.createCompilerHost(options);
    const originalRead = host.readFile.bind(host);
    const originalExists = host.fileExists.bind(host);
    const originalSource = host.getSourceFile.bind(host);
    host.readFile = (file) => files.get(resolve(file)) ?? originalRead(file);
    host.fileExists = (file) => files.has(resolve(file)) || originalExists(file);
    host.getSourceFile = (file, language, onError, fresh) => files.has(resolve(file))
      ? ts.createSourceFile(file, files.get(resolve(file))!, language, true)
      : originalSource(file, language, onError, fresh);
    const program = ts.createProgram([...files.keys()], options, host);
    const diagnostics = ts.getPreEmitDiagnostics(program);
    const messages = ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCanonicalFileName: (file) => file,
      getCurrentDirectory: () => repoRoot,
      getNewLine: () => '\n',
    });
    expect(diagnostics, messages).toHaveLength(0);
  }, 30000);

  it('lists the real required and optional MCP inputs', () => {
    const schemas = {
      list_regressions: listRegressionsInputSchema,
      list_horizontal_overflow: listHorizontalOverflowInputSchema,
      inspect_diff_cluster_dom: inspectDiffClusterDomInputSchema,
      get_suggested_fix: getSuggestedFixInputSchema,
      verify_css_patch: verifyCssPatchInputSchema,
      promote_baseline: promoteBaselineInputSchema,
      accept_baseline: acceptBaselineInputSchema,
      recent_runs: recentRunsInputSchema,
    };
    const rows = [...articleElement('integrations/mcp').querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(Object.keys(schemas).length);
    for (const row of rows) {
      const [name, inputs] = [...row.querySelectorAll('td')].map((cell) => cell.textContent ?? '');
      const inputSchema = schemas[name as keyof typeof schemas];
      expect(inputSchema, name).toBeDefined();
      const schema: Record<string, { isOptional(): boolean }> = inputSchema.shape;
      const requiredText = inputs.startsWith('optional ') ? '' : inputs.split(';')[0];
      const required = requiredText.match(/\b[a-z_]+\b/g)?.filter((key) => key !== 'true') ?? [];
      expect(required.sort(), name).toEqual(
        Object.entries(schema).filter(([, value]) => !value.isOptional()).map(([key]) => key).sort(),
      );
      const documented = inputs.match(/\b[a-z_]+\b/g)?.filter((key) => !['true', 'optional'].includes(key)) ?? [];
      expect([...new Set(documented)].sort(), name).toEqual(Object.keys(schema).sort());
    }
  });

  it.each([200, 503])('the Slack adapter translates a monitor alert and handles upstream HTTP %s', async (status) => {
    const code = snippets('integrations/slack')[0];
    const request = Object.assign(Readable.from([JSON.stringify({
      tool: 'frontguard-monitor', timestamp: '2026-10-20T00:00:00Z', alerts: [],
      summary: { total: 3, passed: 2, alerted: 1 },
    })]), { method: 'POST', url: '/alerts' });
    const response = { writeHead: vi.fn().mockReturnThis(), end: vi.fn() };
    let handle!: (req: typeof request, res: typeof response) => Promise<void>;
    const upstream = vi.fn().mockResolvedValue(new Response(null, { status }));
    const module = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
    new Function('require', 'exports', 'process', 'fetch', module.outputText)(
      (name: string) => {
        if (name !== 'node:http') throw new Error(`Unexpected adapter import: ${name}`);
        return { createServer: (listener: typeof handle) => {
          handle = listener;
          return { listen: vi.fn() };
        } };
      },
      {}, { env: { SLACK_WEBHOOK_URL: 'https://slack.example.test/hook' } }, upstream,
    );
    await handle(request, response);
    expect(upstream).toHaveBeenCalledOnce();
    expect(upstream.mock.calls[0][0]).toBe('https://slack.example.test/hook');
    expect(JSON.parse(upstream.mock.calls[0][1].body)).toEqual({
      text: 'Frontguard: 1 of 3 checks alerted',
    });
    expect(response.writeHead).toHaveBeenCalledWith(status === 200 ? 200 : 502);
  });

  it('validates config snippets in docs and skills against the live Zod configSchema', () => {
    const configBlocks = [
      ...snippets('cli/configuration').filter((text) => text.includes('export default {')),
      ...['skills/frontguard/SKILL.md', 'skills/frontguard/references/setup.md'].flatMap((file) =>
        [...readFileSync(`${repoRoot}/${file}`, 'utf8').matchAll(/```(?:typescript|ts)\n([\s\S]*?)```/g)]
          .map((match) => match[1])
          .filter((text) => text.includes('defineConfig(')),
      ),
    ];
    expect(configBlocks.length).toBeGreaterThanOrEqual(4);

    for (const block of configBlocks) {
      const transpiled = ts.transpileModule(block, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      });
      const exportsObj: { default?: unknown } = {};
      new Function('require', 'exports', transpiled.outputText)(
        (mod: string) => {
          if (mod === '@frontguard/cli') return { defineConfig: (cfg: unknown) => cfg };
          throw new Error(`Unexpected import: ${mod}`);
        },
        exportsObj,
      );
      const parsed = configSchema.safeParse(exportsObj.default);
      expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true);
    }
  });

  it('documents every config setting, every page setting and every option of the run command', () => {
    const names = (id: string) =>
      [...articleElement(id).querySelectorAll('tbody td:first-child')].flatMap((cell) =>
        (cell.textContent ?? '').split(', '),
      );
    const settings = names('cli/configuration');
    // Set by the command line and the config loader, not in a config file.
    const internal = ['includeAllRoutes', 'explicitBaseUrl', 'configDir', 'configFile', 'noConfigFile', 'somePages', 'unlisted'];
    expect(settings).toEqual(
      expect.arrayContaining(Object.keys(configSchema.shape).filter((key) => !internal.includes(key))),
    );

    const routeEntry = configSchema.shape.routes.unwrap().element.options.find(
      (option) => 'shape' in option,
    );
    // `mode` is the older way to write `modes` with one name.
    const pageSettings = Object.keys((routeEntry as { shape: object }).shape).filter((key) => key !== 'mode');
    expect(pageSettings.length).toBeGreaterThan(5);
    const pageTable = [...articleElement('cli/configuration').querySelectorAll('h3')].find(
      (heading) => heading.textContent === 'One page',
    )?.nextElementSibling?.nextElementSibling;
    expect(
      [...(pageTable?.querySelectorAll('td:first-child') ?? [])].flatMap((cell) => (cell.textContent ?? '').split(', ')),
    ).toEqual(expect.arrayContaining(pageSettings));

    // The same lists for agents.
    const llms = readFileSync(`${repoRoot}/apps/web/public/llms-full.txt`, 'utf8');
    for (const setting of [...Object.keys(configSchema.shape), ...pageSettings]) {
      if (!internal.includes(setting)) expect(llms, setting).toMatch(new RegExp(`\`${setting}[\`.]`));
    }
    for (const { id, label } of articles) expect(llms).toContain(`[${label}](https://frontguard.dev/docs/${id})`);
    const exitCodes = [...articleElement('cli/commands').querySelectorAll('td')].filter((cell) => /^\d$/.test(cell.textContent ?? ''));
    expect(exitCodes).toHaveLength(3);
    for (const cell of exitCodes) expect(llms).toContain(`- \`${cell.textContent}\`: `);

    const cli = readFileSync(`${repoRoot}/packages/cli/src/cli/index.ts`, 'utf8');
    const run = cli.slice(cli.indexOf(".command('run'"), cli.indexOf(".command('init')"));
    const options = [...run.matchAll(/\.option\(\s*'(?:-\w, )?(--[\w-]+)/g)].map((match) => match[1]);
    expect(options.length).toBeGreaterThan(20);
    const commands = articleElement('cli/commands').textContent ?? '';
    for (const option of options) expect(commands, option).toContain(option);
  });

  it('gives workflow examples the action versions that `init --ci` writes', () => {
    const template = readFileSync(`${repoRoot}/packages/cli/src/templates/github-actions.ts`, 'utf8');
    const versionsIn = (text: string) =>
      [...text.matchAll(/uses: (actions\/[\w-]+)@(v\d+)/g)].map((match) => [match[1], match[2]] as const);
    const versions = new Map(versionsIn(template));
    const docs = [
      ...articles.map(({ id }) => [id, snippets(id).join('\n')] as const),
      ...['apps/web/public/llms-full.txt', 'skills/frontguard/references/ci.md'].map(
        (file) => [file, readFileSync(`${repoRoot}/${file}`, 'utf8')] as const,
      ),
    ];
    const used = docs.flatMap(([name, text]) => versionsIn(text).map((use) => [name, ...use] as const));
    expect(used.length).toBeGreaterThan(10);
    for (const [name, action, version] of used) expect(`${action}@${version}`, name).toBe(`${action}@${versions.get(action)}`);
  });

  it('aligns guides/cloud-api endpoint rows with public/openapi.json', () => {
    const openapi = JSON.parse(
      readFileSync(`${repoRoot}/apps/web/public/openapi.json`, 'utf8'),
    ) as { paths: Record<string, Record<string, unknown>> };
    const rows = [...articleElement('guides/cloud-api').querySelectorAll('tbody tr')];
    expect(rows.length).toBeGreaterThanOrEqual(7);

    for (const row of rows) {
      const methodAndPath = (row.querySelector('td')?.textContent ?? '').trim();
      const [method, path] = methodAndPath.split(/\s+/);
      expect(openapi.paths[path], `Unknown OpenAPI path: ${methodAndPath}`).toBeDefined();
      expect(
        openapi.paths[path]?.[method.toLowerCase()],
        `Unknown OpenAPI method: ${methodAndPath}`,
      ).toBeDefined();
    }
  });

  it('documents artifact-only ignore rules for default and custom Playwright baseline paths', () => {
    expect(snippetsOf('playwright/setup', '.gitignore')).toEqual(
      ['__visual_baselines__', 'artifacts/visual'].map(
        (directory) => `${directory}/*.current.png\n${directory}/*.diff.png`,
      ),
    );
  });

  // Once npm has this version there is no separate list of options for the published one.
  it.runIf(NPM_IS_BEHIND)('matches the Playwright setup to the installed published example package and clock requirement', () => {
    // The @frontguard/playwright workspace can be ahead of this registry-installed alias.
    const publishedPackage = ts.resolveModuleName(
      '@frontguard/playwright-published',
      resolve(repoRoot, 'apps/web/src/test/docs-contracts.test.ts'),
      { moduleResolution: ts.ModuleResolutionKind.Bundler },
      ts.sys,
    ).resolvedModule;
    if (publishedPackage?.packageId?.name !== '@frontguard/playwright') {
      throw new Error('The published Playwright example package is missing');
    }
    const publishedVersion = publishedPackage.packageId.version;
    const setup = articleElement('playwright/setup');
    const examples = snippets('playwright/setup');

    expect(setup.textContent).toContain('Playwright 1.45 or later');
    expect(examples, `Setup must install the pinned registry package ${publishedVersion}`).toContain(
      `$ npm install -D @playwright/test @frontguard/playwright@${publishedVersion}`,
    );
    const testExamples = examples.filter((example) => example.includes("from '@frontguard/playwright'"));
    expect(testExamples).toHaveLength(1);
    expect(testExamples[0]).toContain("visualTest(page, 'pricing-annual')");
    expect(setup.querySelector('a[href="/docs/playwright/api"]')).not.toBeNull();

    const options = articleElement('playwright/api');
    expect(options.textContent).toContain(`The published ${publishedVersion} package`);
    expect(options.textContent).toContain('baseline, current, and diff PNGs');
    const declarations = ts.createSourceFile(
      publishedPackage.resolvedFileName,
      readFileSync(publishedPackage.resolvedFileName, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const optionsDeclaration = declarations.statements.find(
      (statement): statement is ts.InterfaceDeclaration =>
        ts.isInterfaceDeclaration(statement) && statement.name.text === 'VisualTestOptions',
    );
    expect(optionsDeclaration).toBeDefined();
    const publishedHeading = [...options.querySelectorAll('h3')].find(
      (heading) => heading.textContent === 'Published package',
    );
    const publishedRows = [
      ...(publishedHeading?.nextElementSibling?.querySelectorAll<HTMLTableRowElement>('tbody tr') ??
        []),
    ];
    const declaredOptions = optionsDeclaration?.members.filter(ts.isPropertySignature) ?? [];
    expect(
      Object.fromEntries(publishedRows.map((row) => [row.cells[0].textContent, row.cells[1].textContent])),
    ).toEqual(
      Object.fromEntries(
        declaredOptions.map((option) => [
          option.name.getText(declarations),
          documentedType(option.type?.getText(declarations) ?? ''),
        ]),
      ),
    );
  });

  it('keeps skills/frontguard Playwright reference and apps/demo free of stale options and CDN scripts', () => {
    const pwRef = readFileSync(`${repoRoot}/skills/frontguard/references/playwright.md`, 'utf8');
    expect(pwRef).toContain('FRONTGUARD_UPDATE=1');
    expect(pwRef).toContain("'__visual_baselines__'");
    expect(pwRef).toContain('default `0.01`');
    expect(pwRef).not.toContain('UPDATE_SNAPSHOTS=1');
    expect(pwRef).not.toContain('.frontguard/playwright');
    expect(pwRef).not.toContain('timeoutMs');

    const demoLayout = readFileSync(`${repoRoot}/apps/demo/app/layout.tsx`, 'utf8');
    expect(demoLayout).not.toContain('cdn.tailwindcss.com');
  });
});
