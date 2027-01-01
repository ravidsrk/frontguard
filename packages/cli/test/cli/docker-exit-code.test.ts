import { afterEach, expect, it, vi } from 'vitest';
import { maybeRunInDocker } from '../../src/cli/run.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// R-1341: 127 is not in the documented exit codes, and a shell uses it for a command that it does not find.
it('ends with 2 when there is no Docker, as every check that could not run', async () => {
  vi.stubEnv('PATH', '/nowhere');
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(await maybeRunInDocker(['node', 'frontguard', 'run', '--docker'])).toBe(2);
  expect(said.mock.calls.join()).toContain('Docker');
});
