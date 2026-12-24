/** The contract names every API route that clients call (C-35). */
import { expect, it } from 'vitest';
import { app } from '../src/index.js';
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
