import { describe, it, expect, afterEach } from 'vitest';
import { join, relative } from 'node:path';
import { createTempDir, writeFiles } from '../fixtures/helpers.js';
import { parseImports, buildDependencyGraph, unresolvedImports } from '../../src/graph/parser.js';

let cleanup: (() => void) | undefined;

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

describe('parseImports', () => {
  it('extracts ES module imports from a file', () => {
    const tmp = createTempDir();
    cleanup = tmp.cleanup;
    writeFiles(tmp.dir, {
      'index.ts': `
        import Button from './Button';
        import { useState } from 'react';
        import './styles.css';
      `,
      'Button.ts': 'export default function Button() {}',
      'styles.css': 'body { margin: 0; }',
    });
    const imports = parseImports(`${tmp.dir}/index.ts`);
    // Should resolve ./Button and ./styles.css, skip 'react' (bare specifier)
    expect(imports.length).toBeGreaterThanOrEqual(1);
    const names = imports.map(f => f.split('/').pop());
    expect(names).toContain('Button.ts');
  });

  it('extracts CSS @import', () => {
    const tmp = createTempDir();
    cleanup = tmp.cleanup;
    writeFiles(tmp.dir, {
      'main.css': `@import './reset.css';`,
      'reset.css': '* { margin: 0; }',
    });
    const imports = parseImports(`${tmp.dir}/main.css`);
    expect(imports.length).toBe(1);
    expect(imports[0]).toContain('reset.css');
  });

  it('extracts require() calls', () => {
    const tmp = createTempDir();
    cleanup = tmp.cleanup;
    writeFiles(tmp.dir, {
      'index.js': `const utils = require('./utils');`,
      'utils.js': 'module.exports = {};',
    });
    const imports = parseImports(`${tmp.dir}/index.js`);
    expect(imports.length).toBeGreaterThanOrEqual(1);
    expect(imports[0]).toContain('utils');
  });

  it('skips bare specifiers (node_modules)', () => {
    const tmp = createTempDir();
    cleanup = tmp.cleanup;
    writeFiles(tmp.dir, {
      'index.ts': `
        import React from 'react';
        import lodash from 'lodash';
        import { join } from 'node:path';
      `,
    });
    const imports = parseImports(`${tmp.dir}/index.ts`);
    // All are bare specifiers — should be empty
    expect(imports).toHaveLength(0);
  });

  it('returns empty array for non-existent file', () => {
    const imports = parseImports('/nonexistent/file.ts');
    expect(imports).toHaveLength(0);
  });

  it('reports relative imports that do not resolve and skips bare specifiers', () => {
    const tmp = createTempDir();
    cleanup = tmp.cleanup;
    writeFiles(tmp.dir, {
      'package.json': '{ "dependencies": { "react": "19" } }',
      'index.ts': "import './missing';\nimport 'react';\n",
    });
    expect(unresolvedImports(`${tmp.dir}/index.ts`)).toEqual(['./missing']);
    expect(unresolvedImports('/nonexistent/file.ts')).toEqual([]);
  });

  it('reports a bare name that nobody declares, because it can be an alias of the bundler', () => {
    const tmp = createTempDir();
    cleanup = tmp.cleanup;
    writeFiles(tmp.dir, {
      'package.json': '{ "name": "@acme/shop", "dependencies": { "react": "19" } }',
      'src/package.json': '{ "devDependencies": { "@scope/pkg": "1", "@types/estree": "1" } }',
      'node_modules/hoisted/package.json': '{}',
      'src/index.ts': [
        "import 'react/jsx-runtime'; ",
        "import '@scope/pkg/deep';",
        "import type { Node } from 'estree';",
        "import 'node:fs';",
        "import 'path';",
        "import 'hoisted';",
        "import '@acme/shop/config';",
        "import 'server-only';",
        "import '@components/Btn';",
        "import 'widgets/Card';",
        "import '#internal';",
      ].join('\n'),
      'src/page.css': "@import 'reset.css';\n@import 'gone.css';\n@import url('https://fonts.example/a.css');\n",
      'src/reset.css': '',
    });
    expect(unresolvedImports(`${tmp.dir}/src/index.ts`, tmp.dir)).toEqual([
      '@components/Btn',
      'widgets/Card',
      '#internal',
    ]);
    expect(unresolvedImports(`${tmp.dir}/src/page.css`, tmp.dir)).toEqual(['gone.css']);
    expect(parseImports(`${tmp.dir}/src/page.css`, tmp.dir)).toEqual([`${tmp.dir}/src/reset.css`]);
  });

  const aliasFiles = {
    'package.json': '{}',
    'src/page.ts': "import '@components/Btn';\n",
    'src/components/Btn.ts': '',
  };
  it.each<[string, Record<string, string>]>([
    ['a file it extends', {
      'tsconfig.json': '{ "extends": "./config/base" }',
      'config/base.json': '{ "compilerOptions": { "paths": { "@components/*": ["../src/components/*"] } } }',
    }],
    ['a list of files it extends, the last one first', {
      'tsconfig.json': '{ "extends": ["./one.json", "./two.json", "./tsconfig.json"] }',
      'one.json': '{ "compilerOptions": { "paths": { "@components/*": ["./nowhere/*"] } } }',
      'two.json': '{ "compilerOptions": { "paths": { "@components/*": ["./src/components/*"] } } }',
    }],
    ['a package it extends, with its own baseUrl', {
      'tsconfig.json': '{ "extends": "@acme/tsconfig/web.json", "compilerOptions": { "baseUrl": "./src" } }',
      'node_modules/@acme/tsconfig/web.json': '{ "compilerOptions": { "paths": { "@components/*": ["./components/*"] } } }',
    }],
    ['a project it refers to, as in the Vite starter', {
      'tsconfig.json': '{ "files": [], "references": [{ "path": "./tsconfig.node.json" }, { "path": "./tsconfig.app.json" }] }',
      'tsconfig.node.json': '{}',
      'tsconfig.app.json': '{ "compilerOptions": { "paths": { "@components/*": ["./src/components/*"] } } }',
    }],
    ['a file with globs and comments', {
      'tsconfig.json': `{
        // where "things" are
        "compilerOptions": { "paths": { "@components/*": ["./src/components/*"], /* old */ } },
        "include": ["**/*.ts", "src/**/*"],
      }`,
    }],
  ])('follows path aliases from %s', (_where, files) => {
    const tmp = createTempDir();
    cleanup = tmp.cleanup;
    writeFiles(tmp.dir, { ...aliasFiles, ...files });
    expect(parseImports(`${tmp.dir}/src/page.ts`, tmp.dir)).toEqual([`${tmp.dir}/src/components/Btn.ts`]);
    expect(unresolvedImports(`${tmp.dir}/src/page.ts`, tmp.dir)).toEqual([]);
  });

  it('finds files below baseUrl and in the SvelteKit lib folder', () => {
    const tmp = createTempDir();
    cleanup = tmp.cleanup;
    writeFiles(tmp.dir, {
      'tsconfig.json': '{ "compilerOptions": { "baseUrl": "src" } }',
      'src/page.ts': "import 'components/Btn';\nimport '$lib/api';\nimport '$app/navigation';\n",
      'src/components/Btn.ts': '',
      'src/lib/api.ts': '',
    });
    expect(parseImports(`${tmp.dir}/src/page.ts`, tmp.dir)).toEqual([
      `${tmp.dir}/src/components/Btn.ts`,
      `${tmp.dir}/src/lib/api.ts`,
    ]);
    expect(unresolvedImports(`${tmp.dir}/src/page.ts`, tmp.dir)).toEqual([]);
  });

  describe('ways to import a file', () => {
    /** What `file` with this text imports, by the file name, and what leads nowhere. */
    const read = (file: string, text: string): { found: string[]; missing: string[] } => {
      const tmp = createTempDir();
      cleanup = tmp.cleanup;
      writeFiles(tmp.dir, {
        'package.json': '{ "dependencies": { "react": "19" } }',
        'x.ts': '', 'y.ts': '', 'x.css': '', 'y.css': '',
        'texts/de.json': '{}', 'texts/en.json': '{}', 'texts/more/fr.json': '{}', 'texts/readme.md': '',
        [file]: text,
      });
      return {
        found: parseImports(join(tmp.dir, file), tmp.dir).map((path) => relative(tmp.dir, path)).sort(),
        missing: unresolvedImports(join(tmp.dir, file), tmp.dir),
      };
    };

    it.each([
      ['a file for its side effects, before another import', "import './x';\nimport y from './y';"],
      ['two on one line', "import x from './x'; import y from './y'"],
      ['minified code', 'import{a as b}from"./x";export*from"./y";'],
      ['a string as the name', "import { 'a-b' as x } from './x';\nexport { 'c;d' as y } from './y';"],
      ['a comment between the names', "import {\n  a, // it's old\n  b, /* and; this */\n} from './x';\nimport './y';"],
      ['a comment for webpack', "const x = lazy(() => import(/* webpackChunkName: \"x\" */ './x'));\nimport(\n  // later\n  './y'\n);"],
      ['settings after the path', "import('./x', { with: { type: 'json' } });\nrequire( './y' );"],
      ['a template without a variable', 'import(`./x`); require(`./y`);'],
    ])('follows %s', (_name, text) => {
      expect(read('page.tsx', text)).toEqual({ found: ['x.ts', 'y.ts'], missing: [] });
    });

    it.each([
      ['an address without quotes', '@import url(x.css);\n@import url( ./y.css ) screen;'],
      ['CSS modules', '.a { composes: b c from "./x.css"; color: red }\n@value blue, red from "./y.css";'],
      ['minified styles', '@import"x.css";.a{composes:b from "./y.css"}'],
    ])('follows %s', (_name, text) => {
      expect(read('page.module.css', text)).toEqual({ found: ['x.css', 'y.css'], missing: [] });
    });

    it('leaves out comments, addresses and names from the same or a global stylesheet', () => {
      const text = [
        '/* don\'t @import "gone.css"; */',
        '@import url(//fonts.example/a.css);',
        '@import url(https://fonts.example/a.css?family=A;B);',
        '.a { composes: b; } .c { composes: d from global; }',
      ].join('\n');
      expect(read('page.css', text)).toEqual({ found: [], missing: [] });
    });

    it.each(['page.vue', 'page.svelte'])('follows the styles in %s beside its script', (file) => {
      const text = "<script>import './x';</script>\n<style>@import './x.css';\n@import url(y.css);</style>";
      expect(read(file, text)).toEqual({ found: ['x.css', 'x.ts', 'y.css'], missing: [] });
    });

    it('follows the parts of a Vue component in files of their own', () => {
      const text = '<script lang="ts" src="./x.ts"></script>\n<style scoped src="./y.css"></style>';
      expect(read('page.vue', text)).toEqual({ found: ['x.ts', 'y.css'], missing: [] });
    });

    it('takes every file that a path with a variable can mean', () => {
      expect(read('page.ts', 'import(`./texts/${language}.json`)').found).toEqual([
        'texts/de.json', 'texts/en.json', 'texts/more/fr.json',
      ]);
      expect(read('page.ts', "require('./texts/' + name)")).toEqual({
        found: ['texts/de.json', 'texts/en.json', 'texts/more/fr.json', 'texts/readme.md'],
        missing: [],
      });
    });

    it.each([
      ['import(path)', 'import(path)'],
      ['import(`${folder}/x`)', 'import(`${folder}/x`)'],
      ['import(`@/texts/${name}`)', 'import(`@/texts/${name}`)'],
      ['import(`./nowhere/${name}`)', 'import(`./nowhere/${name}`)'],
      ["const all = import.meta.glob('./texts/*.json')", "import.meta.glob('./texts/*.json')"],
      ["require.context('./texts', true)", "require.context('./texts', true)"],
      ['require(name)', 'require(name)'],
    ])('reports %s, because it can be any file', (text, name) => {
      expect(read('page.ts', text)).toEqual({ found: [], missing: [name] });
    });

    it('does not report code that only looks like an import', () => {
      const text = "// import(path)\n/* require(name) */\nstore.import(file); auth.require(role); const a = Array.from('abc');";
      expect(read('page.ts', text)).toEqual({ found: [], missing: [] });
    });
  });

  it('reads a long generated file without semicolons as fast as any other', () => {
    const tmp = createTempDir();
    cleanup = tmp.cleanup;
    const line = (i: number): string => `export type T${i} = number\nexport interface I${i} { a: number }\nexport const n${i} = ${i}`;
    writeFiles(tmp.dir, {
      'ids.ts': `import a, {\n  type B, // it's here\n  c as d\n} from './a'\nexport * as b from './b'\n${Array.from({ length: 8000 }, (_, i) => line(i)).join('\n')}\n`,
      'a.ts': '',
      'b.ts': '',
    });
    const start = performance.now();
    expect(parseImports(`${tmp.dir}/ids.ts`)).toEqual([join(tmp.dir, 'a.ts'), join(tmp.dir, 'b.ts')]);
    expect(performance.now() - start).toBeLessThan(1500);
  });

  it('resolves index files', () => {
    const tmp = createTempDir();
    cleanup = tmp.cleanup;
    writeFiles(tmp.dir, {
      'index.ts': `import { Button } from './components';`,
      'components/index.ts': 'export const Button = () => {};',
    });
    const imports = parseImports(`${tmp.dir}/index.ts`);
    expect(imports.length).toBe(1);
    expect(imports[0]).toContain('components');
  });
});

describe('buildDependencyGraph', () => {
  it('builds a graph from entry files', () => {
    const tmp = createTempDir();
    cleanup = tmp.cleanup;
    writeFiles(tmp.dir, {
      'page.ts': `import { Header } from './Header';`,
      'Header.ts': `import './header.css';`,
      'header.css': 'h1 { color: red; }',
    });
    const graph = buildDependencyGraph([`${tmp.dir}/page.ts`], tmp.dir);
    expect(graph.size).toBeGreaterThanOrEqual(1);
    const pageEntry = graph.get(`${tmp.dir}/page.ts`);
    expect(pageEntry).toBeDefined();
  });

  it('handles circular dependencies without infinite loop', () => {
    const tmp = createTempDir();
    cleanup = tmp.cleanup;
    writeFiles(tmp.dir, {
      'a.ts': `import './b';`,
      'b.ts': `import './a';`,
    });
    // Should not hang or throw
    const graph = buildDependencyGraph([`${tmp.dir}/a.ts`], tmp.dir);
    expect(graph.size).toBeGreaterThanOrEqual(2);
  });

  it('returns empty graph for non-existent entry', () => {
    const graph = buildDependencyGraph(['/nonexistent/entry.ts'], '/nonexistent');
    expect(graph.size).toBe(0); // Non-existent file not added to graph
  });
});
