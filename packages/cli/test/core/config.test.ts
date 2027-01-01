import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  configError,
  configSchema,
  detectSecrets,
  detectFramework,
  mergeConfigs,
} from '../../src/core/config.js';
import { baselineStoragePath } from '../../src/storage/git-orphan.js';
import { defaultWorkers } from '../../src/core/default-workers.js';
import { createTempDir, writeFiles } from '../fixtures/helpers.js';
import { ZodError } from 'zod';

describe('configSchema', () => {
  // R-1373
  it('takes a width or a browser that is listed twice once', () => {
    const config = configSchema.parse({ baseUrl: 'http://localhost:3000', viewports: [800, 375, 800], browsers: ['chromium', 'chromium'], routes: ['/', { path: '/a', viewport: [500, 500] }] });
    expect(config).toMatchObject({ viewports: [800, 375], browsers: ['chromium'], routes: ['/', { path: '/a', viewport: [500] }] });
  });

  it('applies correct defaults for minimal valid config', () => {
    const result = configSchema.parse({ baseUrl: 'http://localhost:3000' });

    expect(result.viewports).toEqual([375, 768, 1440]);
    expect(result.browsers).toEqual(['chromium']);
    expect(result.threshold).toBe(0.1);
    expect(result.workers).toBe(defaultWorkers());
    expect(result.smartRender).toBe(true);
    // Checking every page is what a visual test is for, so leaving some out is a choice.
    expect(result.onlyChanged).toBe(false);
    expect(result.pageTimeout).toBe(30000);
    expect(result.maxHeight).toBe(5000);
    expect(result.outputDir).toBe('./frontguard-report');
    expect(result.version).toBe(1);
    expect(result.ignore).toEqual([]);
    expect(result.fingerprint).toBe('warn');
  });

  it('accepts strict fingerprint mode and rejects an unknown mode', () => {
    const strict = configSchema.parse({
      baseUrl: 'http://localhost:3000',
      fingerprint: 'strict',
    });
    expect(strict.fingerprint).toBe('strict');
    expect(() =>
      configSchema.parse({ baseUrl: 'http://localhost:3000', fingerprint: 'off' }),
    ).toThrow(ZodError);
  });

  // R-1054
  it('refuses a mode of a route that is not in the config', () => {
    const problem = (route: object, modes?: object) => {
      const result = configSchema.safeParse({ baseUrl: 'http://localhost:3000', modes, routes: [{ path: '/', ...route }] });
      return result.success ? undefined : configError(result.error).message;
    };
    const modes = { day: { colorScheme: 'light' }, night: { colorScheme: 'dark' } };
    expect(problem({ modes: ['day', 'nigth'] }, modes)).toContain('routes.0.modes: / asks for the mode "nigth", which is not under modes in the config. Did you mean "night"?');
    expect(problem({ mode: 'nigth' }, modes)).toContain('Did you mean "night"?');
    expect(problem({ modes: ['compact'] })).toContain('It has light, dark.');
    for (const mode of ['nigt', 'Night', 'Dark']) expect(problem({ mode }, modes)).toContain('Did you mean');
    // R-1096
    for (const mode of ['darkk', 'lightt']) expect(problem({ mode })).toContain('Did you mean');
    for (const mode of ['high-contrasr', 'high-contraste', 'high-contrst']) expect(problem({ mode }, { 'high-contrast': {} })).toContain('Did you mean "high-contrast"');
    expect(problem({ mode: 'high-contrast2' }, { 'high-contrast': {} })).toBeUndefined();
    // R-1071
    for (const mode of ['cart', 'card', 'park', 'right', 'flight', 'light2']) expect(problem({ mode })).toBeUndefined();
    for (const route of [{ modes: ['day', 'dark'] }, { modes: false }, { modes: [] }, { modes: { nigth: {} } }, { mode: 'night' }, { mode: 'menu-open' }, { mode: 'dark2' }]) expect(problem(route, modes)).toBeUndefined();
  });

  it('throws ZodError when threshold is a string', () => {
    expect(() =>
      configSchema.parse({
        baseUrl: 'http://localhost:3000',
        threshold: 'high',
      })
    ).toThrow(ZodError);
  });

  it('throws ZodError when baseUrl is missing', () => {
    expect(() => configSchema.parse({})).toThrow(ZodError);
  });

  it('throws ZodError when baseUrl is not a valid URL', () => {
    expect(() => configSchema.parse({ baseUrl: 'not-a-url' })).toThrow(ZodError);
  });

  it('throws ZodError when threshold exceeds 1', () => {
    expect(() =>
      configSchema.parse({ baseUrl: 'http://localhost:3000', threshold: 2 })
    ).toThrow(ZodError);
  });

  it('accepts a fully specified valid config', () => {
    const config = configSchema.parse({
      baseUrl: 'http://localhost:3000',
      version: 1,
      routes: ['/', '/about'],
      viewports: [1024],
      browsers: ['chromium', 'firefox'],
      threshold: 0.05,
      workers: 2,
      smartRender: false,
      pageTimeout: 15000,
      maxHeight: 10000,
      outputDir: './reports',
      ignore: [{ selector: '.ad-banner', description: 'ads' }],
    });

    expect(config.viewports).toEqual([1024]);
    expect(config.browsers).toEqual(['chromium', 'firefox']);
    expect(config.workers).toBe(2);
  });

  // --- Per-route configuration (Task 1.2) --------------------------------
  it('accepts string-only routes (backward compatible)', () => {
    const config = configSchema.parse({
      baseUrl: 'http://localhost:3000',
      routes: ['/', '/about', '/pricing'],
    });
    expect(config.routes).toEqual(['/', '/about', '/pricing']);
  });

  it('accepts RouteConfig objects with per-route threshold', () => {
    const config = configSchema.parse({
      baseUrl: 'http://localhost:3000',
      routes: [{ path: '/checkout', threshold: 0.01 }, { path: '/blog', threshold: 0.5 }],
    });
    expect(config.routes).toHaveLength(2);
    expect((config.routes![0] as { threshold: number }).threshold).toBe(0.01);
  });

  it('accepts mixed string + object route arrays', () => {
    const config = configSchema.parse({
      baseUrl: 'http://localhost:3000',
      routes: ['/', { path: '/checkout', threshold: 0.01 }],
    });
    expect(config.routes![0]).toBe('/');
    expect((config.routes![1] as { path: string }).path).toBe('/checkout');
  });

  it('accepts per-route ignore rules and viewport overrides', () => {
    const config = configSchema.parse({
      baseUrl: 'http://localhost:3000',
      routes: [
        { path: '/blog', ignore: [{ selector: '.timestamp' }], viewport: [1440] },
      ],
    });
    const route = config.routes![0] as {
      ignore: { selector: string }[];
      viewport: number[];
    };
    expect(route.ignore[0].selector).toBe('.timestamp');
    expect(route.viewport).toEqual([1440]);
  });

  it('rejects per-route threshold above 1', () => {
    expect(() =>
      configSchema.parse({
        baseUrl: 'http://localhost:3000',
        routes: [{ path: '/x', threshold: 5 }],
      })
    ).toThrow(ZodError);
  });

  it('rejects route object without a path', () => {
    expect(() =>
      configSchema.parse({
        baseUrl: 'http://localhost:3000',
        routes: [{ threshold: 0.1 }],
      })
    ).toThrow(ZodError);
  });
});

describe('detectSecrets', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('warns when config contains an OpenAI-style key', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    detectSecrets({ apiKey: 'sk-test1234567890123456789' });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Possible API key detected')
    );
  });

  it('warns for nested secrets in arrays', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    detectSecrets({ tokens: ['sk-test1234567890123456789'] });

    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('does not warn for safe values', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    detectSecrets({
      baseUrl: 'http://localhost:3000',
      threshold: 0.1,
      routes: ['/', '/about'],
    });

    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('handles null and non-object input gracefully', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    detectSecrets(null);
    detectSecrets(42);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe('detectFramework', () => {
  let tempDir: string;
  let cleanup: () => void;

  const frameworkCases = [
    { dependency: 'next', framework: 'Next.js' },
    { dependency: '@remix-run/react', framework: 'Remix' },
    { dependency: '@remix-run/node', framework: 'Remix' },
    { dependency: '@remix-run/dev', framework: 'Remix' },
    { dependency: '@react-router/dev', framework: 'React Router' },
    { dependency: 'nuxt', framework: 'Nuxt' },
    { dependency: 'nuxt3', framework: 'Nuxt' },
    { dependency: '@sveltejs/kit', framework: 'SvelteKit' },
    { dependency: 'gatsby', framework: 'Gatsby' },
    { dependency: 'astro', framework: 'Astro' },
    { dependency: '@angular/core', framework: 'Angular' },
    { dependency: 'react-scripts', framework: 'Create React App' },
    { dependency: 'vite', framework: 'Vite' },
  ];

  afterEach(() => {
    cleanup?.();
  });

  it.each(frameworkCases)('detects $framework from $dependency', ({ dependency, framework }) => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, {
      'package.json': JSON.stringify({
        dependencies: { [dependency]: '^1.0.0' },
      }),
    });

    expect(detectFramework(tempDir)).toBe(framework);
  });

  it('detects frameworks from devDependencies', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, {
      'package.json': JSON.stringify({ devDependencies: { astro: '^4.0.0' } }),
    });

    expect(detectFramework(tempDir)).toBe('Astro');
  });

  it.each([
    ['next.config.mjs', 'Next.js'],
    ['nuxt.config.ts', 'Nuxt'],
    ['astro.config.mjs', 'Astro'],
    ['react-router.config.ts', 'React Router'],
  ])('knows the framework by %s when package.json does not name it', (file, framework) => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, { 'package.json': JSON.stringify({ devDependencies: { vite: '^7.0.0' } }), [file]: '' });
    expect(detectFramework(tempDir)).toBe(framework);
  });

  it('does not take Svelte without SvelteKit for SvelteKit', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, { 'package.json': JSON.stringify({ devDependencies: { vite: '^7.0.0', svelte: '^5.0.0' } }), 'svelte.config.js': '' });
    expect(detectFramework(tempDir)).toBe('Vite');
  });

  it.each(['react', 'vue'])('does not return an unsupported %s label', (dependency) => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, {
      'package.json': JSON.stringify({ dependencies: { [dependency]: '^1.0.0' } }),
    });

    expect(detectFramework(tempDir)).toBeNull();
  });

  it('returns null when no framework is detected', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    writeFiles(tempDir, {
      'package.json': JSON.stringify({
        dependencies: { lodash: '^4.0.0' },
      }),
    });

    expect(detectFramework(tempDir)).toBeNull();
  });

  it('returns null when package.json does not exist', () => {
    ({ dir: tempDir, cleanup } = createTempDir());
    // No files at all
    expect(detectFramework(tempDir)).toBeNull();
  });
});

describe('judge config and mergeConfigs', () => {
  it('validates judge config in configSchema', () => {
    const config = configSchema.parse({
      baseUrl: 'http://localhost:3000',
      judge: {
        figmaFileKey: 'fk-123',
        figmaPages: { '/': '1:2', '/pricing': '3:4' },
        figmaScale: 2,
      },
    });
    expect(config.judge).toEqual({
      figmaFileKey: 'fk-123',
      figmaPages: { '/': '1:2', '/pricing': '3:4' },
      figmaScale: 2,
    });
  });

  it('deep-merges ai and judge blocks in mergeConfigs', () => {
    const base = configSchema.parse({
      baseUrl: 'http://localhost:3000',
      ai: { provider: 'openai', model: 'gpt-4o', autoApproveThreshold: 0.9 },
      judge: { figmaFileKey: 'fk-base', figmaScale: 2 },
    });
    const merged = mergeConfigs(base, {
      ai: { provider: 'openai', model: 'gpt-4.1', autoApproveThreshold: 0.85 },
      judge: { figmaPages: { '/': '1:2' } },
    });
    expect(merged.ai).toEqual({
      provider: 'openai',
      model: 'gpt-4.1',
      autoApproveThreshold: 0.85,
      maxCalls: 50,
    });
    expect(merged.judge).toEqual({
      figmaFileKey: 'fk-base',
      figmaScale: 2,
      figmaPages: { '/': '1:2' },
    });
  });

  it('resolves default AI models for openai, anthropic, and gemini when model is omitted', () => {
    const openaiCfg = configSchema.parse({
      baseUrl: 'http://localhost:3000',
      ai: { provider: 'openai' },
    });
    expect(openaiCfg.ai?.model).toBe('gpt-6-luna');

    const anthropicCfg = configSchema.parse({
      baseUrl: 'http://localhost:3000',
      ai: { provider: 'anthropic' },
    });
    expect(anthropicCfg.ai?.model).toBe('claude-sonnet-5-5');

    const geminiCfg = configSchema.parse({
      baseUrl: 'http://localhost:3000',
      ai: { provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/models' },
    });
    expect(geminiCfg.ai?.model).toBe('gemini-3.5-flash-lite');
    expect(geminiCfg.ai?.baseUrl).toBe('https://generativelanguage.googleapis.com/v1beta/models');
  });

  it('accepts the AI budget and request limits', () => {
    const cfg = configSchema.parse({
      baseUrl: 'http://localhost:3000',
      ai: { provider: 'anthropic', maxCalls: 0, maxOutputTokens: 2048, timeoutMs: 30_000 },
    });
    expect(cfg.ai).toEqual({
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      maxCalls: 0,
      maxOutputTokens: 2048,
      timeoutMs: 30_000,
    });
    expect(() =>
      configSchema.parse({ baseUrl: 'http://localhost:3000', ai: { provider: 'openai', maxCalls: -1 } }),
    ).toThrow();
    expect(() =>
      configSchema.parse({ baseUrl: 'http://localhost:3000', ai: { provider: 'openai', maxOutputTokens: 0 } }),
    ).toThrow();
  });

  it('validates ISO string freezeTime, seedRandom, and blockUrls', () => {
    const cfg = configSchema.parse({
      baseUrl: 'http://localhost:3000',
      freezeTime: '2026-01-15T12:00:00Z',
      seedRandom: 42,
      blockUrls: ['*.doubleclick.net/*', 'https://www.google-analytics.com/*'],
    });
    expect(cfg.freezeTime).toBe('2026-01-15T12:00:00Z');
    expect(cfg.seedRandom).toBe(42);
    expect(cfg.blockUrls).toHaveLength(2);

    expect(() =>
      configSchema.parse({
        baseUrl: 'http://localhost:3000',
        freezeTime: 'not-a-valid-date',
      }),
    ).toThrow(ZodError);
  });
});

describe('baseline keys', () => {
  it('stores light and dark captures of one path in the same file', () => {
    const light = baselineStoragePath('/', 1440, 'chromium');
    const dark = baselineStoragePath('/', 1440, 'chromium');
    expect(light).toBe('baselines/_root/1440/chromium.png');
    expect(dark).toBe(light);
  });

  it('rejects two route entries that share a path, viewport, and browser', () => {
    expect(() => configSchema.parse({
      baseUrl: 'http://localhost:3000',
      routes: [
        { path: '/', colorScheme: 'light' },
        { path: '/', colorScheme: 'dark' },
      ],
    })).toThrow(/colorScheme=light/);
    try {
      configSchema.parse({
        baseUrl: 'http://localhost:3000',
        viewports: [1440],
        browsers: ['chromium'],
        routes: [
          { path: '/', colorScheme: 'light' },
          { path: '/', colorScheme: 'dark', label: 'home-dark' },
        ],
      });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ZodError);
      const message = (err as ZodError).issues.map((issue) => issue.message).join('\n');
      expect(message).toContain('routes[0] "/" (colorScheme=light)');
      expect(message).toContain('routes[1] "/" (colorScheme=dark, label=home-dark)');
      expect(message).toContain('baselines/_root/1440/chromium.png');
    }
  });

  it('allows the same path on viewports that do not overlap', () => {
    const config = configSchema.parse({
      baseUrl: 'http://localhost:3000',
      routes: [
        { path: '/', viewport: [375] },
        { path: '/', viewport: [1440] },
      ],
    });
    expect(config.routes).toHaveLength(2);
    expect(baselineStoragePath('/', 375, 'chromium')).not.toBe(baselineStoragePath('/', 1440, 'chromium'));
  });
});

describe('configError', () => {
  // R-918
  it.each([
    [{ path: '/', actions: [{ type: 'tap', selector: '#m' }] }, 'routes.0.actions.0.type: must be "click", "hover", "fill", "press", "waitForSelector" or "wait"'],
    [{ path: '/', actions: [{ type: 'click' }] }, 'routes.0.actions.0.selector: Invalid input: expected string, received undefined'],
    [{ path: '/', viewport: ['wide'] }, 'routes.0.viewport.0: Invalid input: expected number, received string'],
    [{ path: 'about' }, "routes.0.path: route.path must start with '/' and stay within baseUrl origin"],
    ['about', "routes.0: route.path must start with '/' and stay within baseUrl origin"],
    [7, 'routes.0: must be a path such as "/pricing", or an object with a path'],
  ])('says what is wrong inside a route: %j', (route, line) => {
    const { error } = configSchema.safeParse({ baseUrl: 'http://localhost:3000', routes: [route] });
    expect(configError(error!).message).toBe(`Invalid Frontguard config:\n  ${line}`);
  });

  it('gives one line per setting, without repeating its name', () => {
    const { error } = configSchema.safeParse({ baseUrl: 'localhost:3000', viewports: [] });
    expect(configError(error!).message).toBe(
      'Invalid Frontguard config:\n' +
        '  baseUrl: only http:// and https:// URLs are allowed\n' +
        '  viewports: must contain at least one viewport',
    );
  });
});
