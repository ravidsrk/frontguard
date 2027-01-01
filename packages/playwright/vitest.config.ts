import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { setupFiles: ['../cli/test/fixtures/not-in-ci.ts'] } });
