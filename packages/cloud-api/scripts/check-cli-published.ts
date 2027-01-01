/** Pre-deploy guard: sandboxes install a pinned CLI version, which must exist on npm. */
import { FRONTGUARD_CLI_VERSION } from '../src/daytona-runner.js';
import { assertCliPublished } from '../src/ops/cli-published.js';

try {
  await assertCliPublished(FRONTGUARD_CLI_VERSION);
  console.log(`@frontguard/cli@${FRONTGUARD_CLI_VERSION} is on npm`);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
