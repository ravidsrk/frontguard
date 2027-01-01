import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

const MAX_READABLE_KEY_LENGTH = 174;

function safeKeyName(key: string): string {
  const readable = key
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, MAX_READABLE_KEY_LENGTH) || 'baseline';
  const digest = createHash('sha256').update(key).digest('hex');

  return `${readable}-${digest}`;
}

/** Workers can use one file at the same time with `--repeat-each`, so nobody may see half of it. */
function writeWhole(filePath: string, data: Buffer | string): void {
  const partial = path.join(path.dirname(filePath), `.${randomUUID()}.tmp`);
  fs.writeFileSync(partial, data);
  fs.renameSync(partial, filePath);
}

/**
 * File-based baseline storage for visual tests.
 * Stores baselines in a configurable directory (default: __visual_baselines__).
 */
export class BaselineStorage {
  private readonly dir: string;

  constructor(baselineDir: string = '__visual_baselines__') {
    this.dir = path.resolve(baselineDir);
  }

  /**
   * Read a baseline image. Returns null only if it doesn't exist.
   */
  readBaseline(key: string): Buffer | null {
    const filePath = this.getPath(key);
    try {
      return fs.readFileSync(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  /** The baseline that version 0.2.2 saved for a name and a size. */
  findOld(key: string): string | undefined {
    const file = path.join(this.dir, `${key.replace(/[^a-zA-Z0-9_-]/g, '_')}.png`);
    return fs.existsSync(file) ? file : undefined;
  }

  /**
   * Write a baseline image.
   */
  writeBaseline(key: string, data: Buffer): void {
    this.ensureDir();
    writeWhole(this.getPath(key), data);
  }

  /**
   * Write a file with a suffix (e.g., 'current', 'diff').
   */
  writeFile(key: string, suffix: string, data: Buffer): void {
    this.ensureDir();
    writeWhole(this.getPath(key, suffix), data);
  }

  textPath(key: string, ext: string): string {
    if (!/^\.(aria\.txt|json|md)$/.test(ext)) throw new Error('Unknown text snapshot');
    return this.getPath(key).replace(/\.png$/, ext);
  }

  readText(key: string, ext: string): string | null {
    try {
      return fs.readFileSync(this.textPath(key, ext), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  writeText(key: string, ext: string, text: string): void {
    this.ensureDir();
    writeWhole(this.textPath(key, ext), text);
  }

  /**
   * Get the file path for a baseline key and optional suffix.
   */
  getPath(key: string, suffix?: string): string {
    const safeName = safeKeyName(key);
    const filename = suffix ? `${safeName}.${suffix}.png` : `${safeName}.png`;
    return path.join(this.dir, filename);
  }

  /**
   * Ensure the baseline directory exists.
   */
  private ensureDir(): void {
    if (!fs.existsSync(this.dir)) {
      fs.mkdirSync(this.dir, { recursive: true });
    }
  }
}
