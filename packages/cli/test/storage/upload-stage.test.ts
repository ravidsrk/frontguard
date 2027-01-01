import { describe, it, expect, afterEach, vi } from 'vitest';
import { S3CompatibleUploader, UploadTimeoutError } from '../../src/storage/image-upload.js';
import { uploadImages } from '../../src/storage/upload-stage.js';
import { logger } from '../../src/utils/logger.js';
import type { DiffResult, FrontguardConfig } from '../../src/core/types.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function baseConfig(overrides?: Partial<FrontguardConfig>): FrontguardConfig {
  return {
    version: 1,
    baseUrl: 'http://localhost:3000',
    viewports: [1440],
    browsers: ['chromium'],
    threshold: 0.1,
    ignore: [],
    smartRender: true,
    workers: 4,
    pageTimeout: 30_000,
    maxHeight: 5_000,
    outputDir: '/tmp/fg-report',
    ...overrides,
  };
}

function diff(status: DiffResult['status'], withBuffers = true): DiffResult {
  return {
    route: { path: '/home' },
    viewport: 1440,
    browser: 'chromium',
    status,
    diffPercentage: status === 'regression' ? 10 : 0,
    baselineImage: withBuffers ? Buffer.from('base') : undefined,
    currentImage: withBuffers ? Buffer.from('curr') : undefined,
    diffImage: withBuffers ? Buffer.from('diff') : undefined,
  };
}

describe('uploadImages', () => {
  let dir: string;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('gives pages whose names look alike in a key their own images', async () => {
    dir = mkdtempSync(join(tmpdir(), 'fg-upload-'));
    const config = baseConfig({ outputDir: dir, imageUpload: { provider: 'local' } });
    const diffs = ['/a/b', '/a_b', '/日本', '/中国'].map((path) => ({
      ...diff('regression'),
      route: { path },
      currentImage: Buffer.from(path),
    }));
    expect(await uploadImages(diffs, config, 'run1')).toBe(12);
    expect(diffs.map((d) => readFileSync(new URL(d.currentImageUrl!), 'utf8'))).toEqual(['/a/b', '/a_b', '/日本', '/中国']);
    // The first of them keeps its short name.
    expect(diffs[0]!.currentImageUrl).toMatch(/\/a_b-1440-chromium-current\.png$/);
  });

  it('gives pages of two jobs of a workflow different addresses', async () => {
    dir = mkdtempSync(join(tmpdir(), 'fg-upload-'));
    const urls: unknown[] = [];
    // Each job knows only its own page.
    for (const path of ['/製品', '/会社', '/root', '/', '/a/b', '/a_b']) {
      const only = { ...diff('new'), route: { path } };
      await uploadImages([only], baseConfig({ outputDir: dir, imageUpload: { provider: 'local' } }), 'run1');
      urls.push(only.currentImageUrl);
    }
    expect(new Set(urls).size).toBe(6);
  });

  it('keeps the pictures of two apps of one workflow apart', async () => {
    dir = mkdtempSync(join(tmpdir(), 'fg-upload-'));
    const urlOf = async (project?: string, key?: string) => {
      vi.stubEnv('FRONTGUARD_COMMENT_KEY', key);
      const shot = diff('regression');
      await uploadImages([shot], baseConfig({ outputDir: dir, imageUpload: { provider: 'local' }, project }), '5');
      vi.unstubAllEnvs();
      return shot.currentImageUrl;
    };
    const urls = [await urlOf(), await urlOf('shop'), await urlOf('admin'), await urlOf(undefined, 'a job'), await urlOf(undefined, 'other')];
    expect(new Set(urls).size).toBe(5);
    expect(urls[0]).toContain('/frontguard/5/');
    expect(urls[1]).toContain('/shop/5/');
    expect(urls[3]).toContain('/5-a-job/');
  });

  it('keeps the pictures of a page apart from those of its design', async () => {
    dir = mkdtempSync(join(tmpdir(), 'fg-upload-'));
    const page = { ...diff('regression'), mode: 'dark' };
    const design = { ...page, design: { tolerance: 0.05 }, baselineImage: Buffer.from('design') };
    await uploadImages([page, design], baseConfig({ outputDir: dir, imageUpload: { provider: 'local' } }), 'run1');
    expect([page, design].map((d) => readFileSync(new URL((d as DiffResult).baselineImageUrl!), 'utf8'))).toEqual(['base', 'design']);
  });

  // R-1388
  it('gives up after the first image that the server does not take in time', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const upload = vi.spyOn(S3CompatibleUploader.prototype, 'upload').mockRejectedValue(new UploadTimeoutError('the server did not take it within 60 seconds'));
    const config = baseConfig({ imageUpload: { provider: 's3', bucket: 'b', accessKeyId: 'AK', secretAccessKey: 'SK' } });
    try {
      expect(await uploadImages([diff('regression'), diff('regression')], config, 'run1')).toBe(0);
      expect(upload).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls).toEqual([['Image upload failed for /home (baseline): the server did not take it within 60 seconds. The others are not tried']]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('returns 0 when no imageUpload config', async () => {
    const count = await uploadImages([diff('regression')], baseConfig(), 'run1');
    expect(count).toBe(0);
  });

  it('uploads images for regressions and sets URLs (local provider)', async () => {
    dir = mkdtempSync(join(tmpdir(), 'fg-up-'));
    const config = baseConfig({ imageUpload: { provider: 'local', outputDir: dir } });
    const d = diff('regression');
    const count = await uploadImages([d], config, 'run1');
    expect(count).toBe(3);
    expect(d.baselineImageUrl).toContain('file://');
    expect(d.currentImageUrl).toContain('file://');
    expect(d.diffImageUrl).toContain('file://');
  });

  it('skips passing diffs', async () => {
    dir = mkdtempSync(join(tmpdir(), 'fg-up-'));
    const config = baseConfig({ imageUpload: { provider: 'local', outputDir: dir } });
    const d = diff('pass');
    const count = await uploadImages([d], config, 'run1');
    expect(count).toBe(0);
    expect(d.baselineImageUrl).toBeUndefined();
  });

  it('uploads "new" and "changed" diffs', async () => {
    dir = mkdtempSync(join(tmpdir(), 'fg-up-'));
    const config = baseConfig({ imageUpload: { provider: 'local', outputDir: dir } });
    const changed = diff('changed');
    const newp = diff('new');
    const count = await uploadImages([changed, newp], config, 'run1');
    expect(count).toBe(6);
  });

  it('handles diffs without buffers gracefully', async () => {
    dir = mkdtempSync(join(tmpdir(), 'fg-up-'));
    const config = baseConfig({ imageUpload: { provider: 'local', outputDir: dir } });
    const d = diff('regression', false);
    const count = await uploadImages([d], config, 'run1');
    expect(count).toBe(0);
  });
});
