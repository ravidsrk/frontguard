import { redact } from '../../cli/src/utils/redact.js';
import type { TextSnapshotDiff, TextSnapshotKind } from './types.js';

/** The text goes into git, so it has no secret, such as one in the address of a link. One newline at the end and CRLF do not count. */
export function normalizeTextSnapshot(text: string): string {
  return redact(text).replace(/\r\n/g, '\n').replace(/\n$/, '');
}

export function diffTextSnapshot(baseline: string | null, current: string): TextSnapshotDiff['status'] {
  if (baseline === null) return 'new';
  return normalizeTextSnapshot(baseline) === normalizeTextSnapshot(current) ? 'match' : 'mismatch';
}

function clipText(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim() || 'nothing';
  return flat.length > 80 ? `${flat.slice(0, 77)}...` : flat;
}

export function recordTextSnapshots(
  storage: {
    textPath(key: string, ext: string): string;
    readText(key: string, ext: string): string | null;
    writeText(key: string, ext: string, text: string): void;
  },
  key: string,
  items: Array<{ kind: TextSnapshotKind; ext: string; body: string; missing?: string }>,
  write: boolean,
): TextSnapshotDiff[] {
  return items.flatMap((item): TextSnapshotDiff[] => {
    const path = storage.textPath(key, item.ext);
    const body = normalizeTextSnapshot(item.body);
    const saved = storage.readText(key, item.ext);
    // The page does not have the element, and it had none before.
    if (item.missing && saved === null) return [];
    if (write) {
      storage.writeText(key, item.ext, body);
      const status = diffTextSnapshot(saved, body);
      return [{ kind: item.kind, status: status === 'mismatch' ? 'replaced' : status, path }];
    }
    if (saved === null) return [{ kind: item.kind, status: 'new', path }];
    // One of an older version can still have a secret.
    const previous = redact(saved);
    // A checkout on Windows can store the text with CRLF.
    if (previous.replace(/\r\n/g, '\n') === body) return [{ kind: item.kind, status: 'match', path }];
    return [{
      kind: item.kind,
      status: 'mismatch',
      path,
      excerpt: `was ${clipText(previous)} now ${item.missing ? `nothing, because the page has no ${item.missing}` : clipText(body)}`,
    }];
  });
}
