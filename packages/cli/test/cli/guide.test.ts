import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import {
  GUIDE_TOPICS,
  getGuideTopic,
  formatGuideIndex,
} from '../../src/cli/guide.js';
import { main, buildConfig } from '../../src/cli/index.js';
import { createTempDir, writeFiles } from '../fixtures/helpers.js';
import { logger } from '../../src/utils/logger.js';

describe('CLI guide command & topics', () => {
  it('exposes all 5 canonical guide topics', () => {
    const ids = GUIDE_TOPICS.map((t) => t.id);
    expect(ids).toEqual(['setup', 'diffing', 'mcp', 'playwright', 'ci']);
  });

  it('resolves topics case-insensitively and returns undefined for unknown topic', () => {
    expect(getGuideTopic('MCP')?.id).toBe('mcp');
    expect(getGuideTopic('  diffing ')?.id).toBe('diffing');
    expect(getGuideTopic('nonexistent')).toBeUndefined();
  });

  it('formats human-readable guide index with all topics', () => {
    const indexText = formatGuideIndex();
    expect(indexText).toContain('Frontguard Developer & Agent Guide');
    for (const topic of GUIDE_TOPICS) {
      expect(indexText).toContain(topic.id);
      expect(indexText).toContain(topic.summary);
    }
  });

  it('executes `frontguard guide --json` and outputs structured topic index', async () => {
    const chunks: string[] = [];
    const writeSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        chunks.push(String(chunk));
        return true;
      });

    const code = await main(['node', 'frontguard', 'guide', '--json']);
    writeSpy.mockRestore();

    expect(code).toBe(0);
    const parsed = JSON.parse(chunks.join(''));
    expect(parsed.topics).toHaveLength(5);
    expect(parsed.topics[0].id).toBe('setup');
  });

  it('executes `frontguard guide diffing` and prints topic markdown', async () => {
    const chunks: string[] = [];
    const writeSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        chunks.push(String(chunk));
        return true;
      });

    const code = await main(['node', 'frontguard', 'guide', 'diffing']);
    writeSpy.mockRestore();

    expect(code).toBe(0);
    expect(chunks.join('')).toContain('chromaSSIM');
    expect(chunks.join('')).toContain('cwSSIM');
  });

  it('returns exit code 2 for unknown guide topic', async () => {
    const code = await main(['node', 'frontguard', 'guide', 'unknown-topic']);
    expect(code).toBe(2);
  });
});

describe('buildConfig CLI flags for stability, redaction, and colorScheme', () => {
  it('applies --redact-sensitive, --wait-for-stability, and --color-scheme flags', async () => {
    const config = await buildConfig({
      url: 'http://localhost:3000',
      redactSensitive: true,
      waitForStability: true,
      colorScheme: 'dark',
    });

    expect(config.redactSensitive).toBe(true);
    expect(config.waitForStability).toBe(true);
    expect(config.colorScheme).toBe('dark');
  });

  // R-1090
  it('says that --color-scheme changes nothing where the modes of the config set one', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const { dir, cleanup } = createTempDir();
    writeFiles(dir, { 'modes.json': '{"baseUrl":"http://localhost:3000","modes":{"day":{"colorScheme":"light"}}}', 'other.json': '{"baseUrl":"http://localhost:3000","modes":{"contrast":{"contrast":"more"}}}' });
    await buildConfig({ colorScheme: 'dark', config: join(dir, 'other.json') });
    expect(warn).not.toHaveBeenCalled();
    await buildConfig({ colorScheme: 'dark', config: join(dir, 'modes.json') });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('--color-scheme dark changes nothing'));
    warn.mockRestore();
    cleanup();
  });

  it('requests every route without turning off capture stabilization', async () => {
    const enabled = await buildConfig({ url: 'http://localhost:3000' });
    const allRoutes = await buildConfig({ url: 'http://localhost:3000', allRoutes: true });
    expect(enabled.smartRender).toBe(true);
    expect(enabled.includeAllRoutes).toBeUndefined();
    expect(allRoutes.smartRender).toBe(true);
    expect(allRoutes.includeAllRoutes).toBe(true);
  });

  it('says that fixes need a model in the config', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const { dir, cleanup } = createTempDir();
    writeFiles(dir, { 'none.json': '{"baseUrl":"http://localhost:3000"}', 'ai.json': '{"baseUrl":"http://localhost:3000","ai":{"provider":"openai"}}' });
    const said = async (name: string) => {
      warn.mockClear();
      await buildConfig({ url: 'http://localhost:3000', verifyFixes: true, config: join(dir, name) });
      return warn.mock.calls.flat().join(' ');
    };
    expect(await said('none.json')).toContain('No fixes: they need a model');
    expect(await said('ai.json')).not.toContain('No fixes');
    writeFiles(dir, { 'set.json': '{"baseUrl":"http://localhost:3000","generateFixes":true}' });
    warn.mockClear();
    await buildConfig({ config: join(dir, 'set.json') });
    expect(warn).not.toHaveBeenCalled();
    await buildConfig({ config: join(dir, 'set.json'), isRun: true });
    expect(warn.mock.calls.flat().join(' ')).toContain('No fixes: they need a model');
    warn.mockRestore();
    cleanup();
  });

  it('skips pages only when --only-changed asks for it', async () => {
    expect((await buildConfig({ url: 'http://localhost:3000' })).onlyChanged ?? false).toBe(false);
    expect((await buildConfig({ url: 'http://localhost:3000', onlyChanged: true })).onlyChanged).toBe(true);
  });
});
