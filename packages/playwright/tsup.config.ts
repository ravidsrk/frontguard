import { defineConfig, type Options } from 'tsup';

const shared: Options = {
  entry: ['src/index.ts'],
  target: 'node18',
  dts: true,
  splitting: false,
  sourcemap: true,
  external: ['@playwright/test'],
};

export default defineConfig([
  { ...shared, format: ['esm'], clean: true },
  // Playwright loads tests with require() in a project without "type": "module", which is what
  // `npm init -y` makes. Node.js before 22.12 cannot do that with an ES module, and pixelmatch is
  // one, so it is part of this file.
  { ...shared, format: ['cjs'], noExternal: ['pixelmatch'] },
]);
