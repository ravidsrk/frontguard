/** The contract names every API route that clients call (C-35), what they answer and what they read. */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { app } from '../src/index.js';
import type { MonitorScreenshotRef } from '../src/monitor-screenshots.js';
import { OPENAPI_SPEC } from '../src/openapi-spec.js';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** Left out on purpose; apps/web/src/test/openapi.test.ts keeps them out of the public contract. */
const INTERNAL = /^\/v1\/(billing|keys|integrations)(\/|$)/;

it('documents exactly the routes that exist, except internal ones', () => {
  // Parameter names may differ between the code and the contract.
  const shape = (method: string, path: string) =>
    `${method.toLowerCase()} ${path.replace(/:\w+|\{\w+\}/g, '*').replace(/(.)\/$/, '$1')}`;
  const routes = app.routes
    .filter((r) => METHODS.includes(r.method.toLowerCase()) && /^\/(v1|health)/.test(r.path) && !INTERNAL.test(r.path))
    .map((r) => shape(r.method, r.path));
  const paths = (OPENAPI_SPEC as { paths: Record<string, object> }).paths;
  const documented = Object.entries(paths).flatMap(([path, operations]) =>
    Object.keys(operations)
      .filter((method) => METHODS.includes(method))
      .map((method) => shape(method, path)),
  );
  expect([...new Set(documented)].sort()).toEqual([...new Set(routes)].sort());
});

it('documents every status and query parameter that the code of a route names', () => {
  // A function that a route calls can choose the status too: `{ ok: false, status: 403 }`.
  const src = new URL('../src/', import.meta.url);
  const functions = new Map(
    readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts'))
      .flatMap((file) => [...readFileSync(new URL(file, src), 'utf8').matchAll(/^(?:export )?(?:async )?function (\w+)[\s\S]*?^\}/gm)])
      .map((match) => [match[1], match[0]]),
  );
  type Operation = { responses: object; parameters?: { name?: string; $ref?: string }[] };
  const { paths, components } = OPENAPI_SPEC as unknown as {
    paths: Record<string, Record<string, Operation>>;
    components: { parameters: Record<string, { name: string }> };
  };
  const shape = (path: string) => path.replace(/:\w+|\{\w+\}/g, '*').replace(/(.)\/$/, '$1');
  const missing: string[] = [];
  let found = 0;
  for (const { method, path, handler } of app.routes) {
    if (!METHODS.includes(method.toLowerCase()) || !path.startsWith('/v1/') || INTERNAL.test(path)) continue;
    const code = handler.toString();
    // Every member of a team can look, so that check never answers 403.
    const refusals = /requireCap\([^;]*"view"\)/.test(code) ? code.replace(/requireCap\(/g, '') : code;
    const called = [...refusals.matchAll(/(\w+)\)?\(/g)].map((match) => functions.get(match[1]) ?? '');
    const statuses = [
      ...[...code.matchAll(/,\s*([245]\d\d)\s*\)/g)].map((match) => match[1]),
      ...called.flatMap((body) => [...body.matchAll(/\bstatus: (\d{3})\b/g)].map((match) => match[1])),
    ];
    const parameters = [...code.matchAll(/\bquery\(['"](\w+)['"]\)/g)].map((match) => match[1]);
    found += statuses.length + parameters.length;

    const operation = Object.entries(paths).find(([documented]) => shape(documented) === shape(path))![1][method.toLowerCase()];
    const names = (operation.parameters ?? []).map((p) => p.name ?? components.parameters[p.$ref!.split('/').pop()!].name);
    for (const status of new Set(statuses)) if (!(status in operation.responses)) missing.push(`${method} ${path} ${status}`);
    for (const name of new Set(parameters)) if (!names.includes(name)) missing.push(`${method} ${path} ?${name}`);
  }
  expect(found).toBeGreaterThan(80);
  expect(missing).toEqual([]);
});

it('resolves every reference', () => {
  const missing: string[] = [];
  JSON.stringify(OPENAPI_SPEC, (key, value: unknown) => {
    if (key === '$ref') {
      const target = String(value).slice(2).split('/').reduce<unknown>((at, part) => (at as Record<string, unknown>)?.[part], OPENAPI_SPEC);
      if (!target) missing.push(String(value));
    }
    return value;
  });
  expect(missing).toEqual([]);
});

// R-911: the schema allows no other fields, so a client that checks the answer would refuse them.
it('describes every field of a screenshot in the history of a monitor', () => {
  const every: Required<MonitorScreenshotRef> = {
    r2Key: 'k', route: '/', viewport: 1440, browser: 'chromium', type: 'current',
    comparedWith: null, answer: 'needed', rejected: true, first: true, leftOut: true,
  };
  const { properties } = (OPENAPI_SPEC as unknown as { components: { schemas: Record<string, { properties: object }> } }).components.schemas.MonitorScreenshotRef!;
  expect(Object.keys(properties).sort()).toEqual(Object.keys(every).sort());
});
