/**
 * Loads `guide` from a sibling file so the static markdown guide text stays
 * out of the published bin (`dist/cli/index.js`) unless `frontguard guide` is invoked.
 */
import type { GUIDE_TOPICS, getGuideTopic, formatGuideIndex } from './guide.js';

export async function loadGuide(): Promise<{
  GUIDE_TOPICS: typeof GUIDE_TOPICS;
  getGuideTopic: typeof getGuideTopic;
  formatGuideIndex: typeof formatGuideIndex;
}> {
  let dir = import.meta.url;
  for (let n = 0; n < 4; n++) {
    const slash = dir.lastIndexOf('/');
    if (slash <= 0) break;
    dir = dir.slice(0, slash);
    for (const file of ['guide.js', 'guide.ts']) {
      try {
        return await import(new URL(file, `${dir}/`).href);
      } catch {
        // Source and built bin resolve beside the entry.
      }
    }
  }
  throw new Error('Could not load guide command module');
}
