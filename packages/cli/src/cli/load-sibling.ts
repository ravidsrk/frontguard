/**
 * Loads a command from a file of its own beside the entry, so it stays out of the
 * published bin (`dist/cli/index.js`) unless it is used. A literal relative import would be
 * bundled into it. A computed address is not.
 */
export async function loadSibling<T>(name: string): Promise<T> {
  let dir = import.meta.url;
  for (let n = 0; n < 4; n++) {
    const slash = dir.lastIndexOf('/');
    if (slash <= 0) break;
    dir = dir.slice(0, slash);
    for (const file of [`${name}.js`, `${name}.ts`]) {
      try {
        return (await import(new URL(file, `${dir}/`).href)) as T;
      } catch {
        // Source and built bin resolve beside the entry.
      }
    }
  }
  throw new Error(`Could not load the module ${name}`);
}
