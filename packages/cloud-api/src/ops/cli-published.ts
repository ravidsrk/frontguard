/** Fails when npm does not have the CLI version that sandboxes install. */
export async function assertCliPublished(version: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const res = await fetchImpl(`https://registry.npmjs.org/@frontguard%2fcli/${version}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) {
    throw new Error(`@frontguard/cli@${version} is not on npm, so every cloud run would fail. Publish it before deploying.`);
  }
  if (!res.ok) throw new Error(`Could not check @frontguard/cli@${version} on npm (HTTP ${res.status}).`);
}
