import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { setupFiles: ['./test/helpers/no-network.ts'] },
});
