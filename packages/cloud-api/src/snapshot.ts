import { Daytona } from '@daytona/sdk';
import { Image } from '@daytona/sdk/v0';
import {
  FRONTGUARD_SNAPSHOT as SNAPSHOT_NAME,
  INSTALL_CLI_COMMAND,
  SANDBOX_IMAGE,
  installBrowsersCommand,
} from './daytona-runner.js';

// ---------------------------------------------------------------------------
// Snapshot management — pre-bake a sandbox with Playwright + Frontguard
// ---------------------------------------------------------------------------

/**
 * Creates a Daytona snapshot with Playwright, its browsers and Frontguard
 * pre-installed. Sandboxes created from this snapshot skip the ~60s
 * install step and boot in sub-100ms.
 *
 * Run this once (or on version bumps) via:
 *   npx tsx packages/cloud-api/src/snapshot-cli.ts create
 */
export async function createFrontguardSnapshot(): Promise<string> {
  const daytona = new Daytona().v0;

  console.log('Creating Frontguard snapshot...');

  // Build a custom image with Playwright baked in
  const image = Image.base(SANDBOX_IMAGE)
    .runCommands(
      INSTALL_CLI_COMMAND,
      installBrowsersCommand(['chromium', 'firefox', 'webkit']),
      'mkdir -p /home/daytona/output',
    );

  const snapshot = await daytona.snapshot.create(
    {
      name: SNAPSHOT_NAME,
      image,
      resources: {
        cpu: 2,
        memory: 4, // 4 GiB for Chromium
        disk: 10,
      },
      entrypoint: ['/bin/bash'],
    },
    {
      onLogs: (chunk: string) => console.log(chunk),
      timeout: 0, // No timeout — image build can be slow
    },
  );

  console.log(`\n✅ Snapshot created: ${snapshot.name} (${snapshot.id})`);
  console.log(`   Image: ${snapshot.imageName}`);
  console.log(`   State: ${snapshot.state}`);
  console.log(`\nSandboxes will now boot from this snapshot in sub-100ms.`);

  return snapshot.name;
}

/**
 * Lists available Frontguard snapshots
 */
export async function listSnapshots(): Promise<void> {
  const daytona = new Daytona().v0;
  const result = await daytona.snapshot.list();

  console.log(`Found ${result.total} snapshots:`);
  for (const snap of result.items) {
    const isFrontguard = snap.name === SNAPSHOT_NAME ? ' ⭐' : '';
    console.log(`  ${snap.name} — ${snap.state} (${snap.imageName})${isFrontguard}`);
  }
}

/**
 * Deletes the Frontguard snapshot (for rebuilding)
 */
export async function deleteFrontguardSnapshot(): Promise<void> {
  const daytona = new Daytona().v0;
  const snapshot = await daytona.snapshot.get(SNAPSHOT_NAME);
  await daytona.snapshot.delete(snapshot);
  console.log(`✅ Snapshot "${SNAPSHOT_NAME}" deleted.`);
}

// CLI entrypoint — run via: npx tsx packages/cloud-api/src/snapshot-cli.ts [create|list|delete]
