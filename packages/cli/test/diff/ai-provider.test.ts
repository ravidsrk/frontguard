import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { PNG } from 'pngjs';
import {
  AI_REQUEST_DEFAULTS,
  AIAnalysisError,
  CLASSIFICATION_SCHEMA,
  DEFAULT_AI_MODELS,
  buildRequest,
  callModel,
  clampConfidence,
  comparisonImages,
  describeView,
  effortFor,
  elideImages,
  httpError,
  parseModelJson,
  parseResponse,
  parseRetryAfterMs,
  redactSecrets,
  redactUrl,
  resolveApiKey,
  resolveBaseUrl,
  summarizeErrorBody,
  supportsServerSideFallback,
  pageImages,
  validateBaseUrl,
  validateClassification,
  withViewNote,
  type ModelRequest,
} from '../../src/diff/ai-provider.js';
import { createTestPng } from '../fixtures/helpers.js';

const IMG = pageImages(createTestPng(10, 10, 10, 20, 30), 'baseline').images[0];

function req(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    provider: 'openai',
    model: 'gpt-6-luna',
    apiKey: 'secret-key',
    system: 'system text',
    userText: 'user text',
    images: [IMG],
    schema: CLASSIFICATION_SCHEMA,
    ...overrides,
  };
}

const NO_ENV = {} as NodeJS.ProcessEnv;
const VALID = JSON.stringify({
  classification: 'intentional',
  explanation: 'Theme changed',
  severity: 'info',
  confidence: 0.8,
  suggestedFix: null,
});

describe('defaults', () => {
  it('pins active vendor models and shared limits', () => {
    expect(DEFAULT_AI_MODELS).toEqual({
      openai: 'gpt-6-luna',
      anthropic: 'claude-sonnet-5-5',
      gemini: 'gemini-3.5-flash-lite',
    });
    expect(AI_REQUEST_DEFAULTS.maxOutputTokens).toBeGreaterThanOrEqual(4096);
    expect(AI_REQUEST_DEFAULTS.retries).toBe(2);
  });
});

describe('buildRequest', () => {
  it('OpenAI first party: strict schema, max_completion_tokens, bearer auth', () => {
    const built = buildRequest(req(), NO_ENV);
    expect(built.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(built.firstParty).toBe(true);
    expect(built.structured).toBe(true);
    expect(built.headers.Authorization).toBe('Bearer secret-key');
    expect(built.body.max_completion_tokens).toBe(AI_REQUEST_DEFAULTS.maxOutputTokens);
    expect(built.body).toHaveProperty('response_format.json_schema.strict', true);
  });

  it('OpenAI custom endpoint: max_tokens, no schema, path appended once', () => {
    const a = buildRequest(req({ baseUrl: 'http://localhost:11434/v1/' }), NO_ENV);
    expect(a.url).toBe('http://localhost:11434/v1/chat/completions');
    expect(a.structured).toBe(false);
    expect(a.body.max_tokens).toBe(AI_REQUEST_DEFAULTS.maxOutputTokens);
    expect(a.body.response_format).toBeUndefined();
    const b = buildRequest(req({ baseUrl: 'https://proxy.example/v1/chat/completions' }), NO_ENV);
    expect(b.url).toBe('https://proxy.example/v1/chat/completions');
  });

  it('reads the base URL from the provider env var', () => {
    const env = { FRONTGUARD_OPENAI_BASE_URL: 'https://openrouter.ai/api/v1' } as NodeJS.ProcessEnv;
    expect(resolveBaseUrl('openai', undefined, env)).toBe('https://openrouter.ai/api/v1');
    expect(buildRequest(req(), env).url).toBe('https://openrouter.ai/api/v1/chat/completions');
  });

  it('Anthropic first party: output_config always, server-side fallback opt-in only for Claude 5 models', () => {
    const sonnetDefault = buildRequest(req({ provider: 'anthropic', model: 'claude-sonnet-5-5' }), NO_ENV);
    expect(sonnetDefault.url).toBe('https://api.anthropic.com/v1/messages');
    expect(sonnetDefault.headers['x-api-key']).toBe('secret-key');
    expect(sonnetDefault.headers['anthropic-version']).toBe('2026-10-21');
    expect(sonnetDefault.body).toHaveProperty('output_config.format.type', 'json_schema');
    expect(sonnetDefault.body.fallbacks).toBeUndefined();
    expect(sonnetDefault.headers['anthropic-beta']).toBeUndefined();

    const sonnetFallback = buildRequest(
      req({ provider: 'anthropic', model: 'claude-sonnet-5-5', allowFallback: true }),
      NO_ENV,
    );
    expect(sonnetFallback.body.fallbacks).toBe('default');
    expect(sonnetFallback.headers['anthropic-beta']).toBe('server-side-fallback-2026-07-01');

    const haiku = buildRequest(
      req({ provider: 'anthropic', model: 'claude-haiku-5-5', allowFallback: true }),
      NO_ENV,
    );
    expect(haiku.body.fallbacks).toBeUndefined();
    expect(haiku.headers['anthropic-beta']).toBeUndefined();
    expect(haiku.body.output_config).toBeDefined();

    // Images first, then the text block.
    const content = (sonnetDefault.body.messages as Array<{ content: Array<{ type: string }> }>)[0].content;
    expect(content.map((c) => c.type)).toEqual(['image', 'text']);
  });

  it('Anthropic custom endpoint: no output_config, no beta header even with allowFallback', () => {
    const built = buildRequest(
      req({
        provider: 'anthropic',
        model: 'claude-sonnet-5-5',
        baseUrl: 'https://gateway.example/v1/messages',
        allowFallback: true,
      }),
      NO_ENV,
    );
    expect(built.url).toBe('https://gateway.example/v1/messages');
    expect(built.body.output_config).toBeUndefined();
    expect(built.body.fallbacks).toBeUndefined();
    expect(built.headers['anthropic-beta']).toBeUndefined();
  });

  it('Gemini first party: header key, systemInstruction, responseJsonSchema', () => {
    const built = buildRequest(req({ provider: 'gemini', model: 'models/gemini-3.5-flash-lite' }), NO_ENV);
    expect(built.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
    expect(built.headers['x-goog-api-key']).toBe('secret-key');
    expect(built.body).toHaveProperty('systemInstruction.parts.0.text', 'system text');
    expect(built.body).toHaveProperty('generationConfig.responseJsonSchema');
    expect(built.body).not.toHaveProperty('generationConfig.temperature');
  });

  it('Gemini custom endpoints accept both base-URL conventions and never append ?key= in URL', () => {
    const models = buildRequest(req({ provider: 'gemini', baseUrl: 'https://proxy.example/v1beta/models' }), NO_ENV);
    expect(models.url).toBe('https://proxy.example/v1beta/models/gpt-6-luna:generateContent');
    expect(models.headers['x-goog-api-key']).toBe('secret-key');
    const root = buildRequest(req({ provider: 'gemini', model: 'g', baseUrl: 'https://proxy.example/v1beta' }), NO_ENV);
    expect(root.url).toBe('https://proxy.example/v1beta/models/g:generateContent');
    expect(root.headers['x-goog-api-key']).toBe('secret-key');
    const full = buildRequest(
      req({ provider: 'gemini', baseUrl: 'https://proxy.example/custom:generateContent' }),
      NO_ENV,
    );
    expect(full.url).toBe('https://proxy.example/custom:generateContent');
    expect(full.headers['x-goog-api-key']).toBe('secret-key');
    expect(models.body).not.toHaveProperty('generationConfig.responseJsonSchema');
  });

  it('rejects non-loopback http:// and non-http(s) base URLs while allowing loopback http://', () => {
    expect(() => validateBaseUrl('http://api.example.com/v1', 'openai')).toThrow(/Refusing insecure base URL/);
    expect(() => buildRequest(req({ baseUrl: 'http://evil.example/v1' }), NO_ENV)).toThrow(/Refusing insecure base URL/);
    expect(() => buildRequest(req({ baseUrl: 'file:///etc/passwd' }), NO_ENV)).toThrow(/Refusing insecure base URL/);
    expect(() => buildRequest(req({ baseUrl: 'not a url' }), NO_ENV)).toThrow(/Invalid base URL/);
    expect(validateBaseUrl('http://localhost:11434/v1', 'openai')).toBe('http://localhost:11434/v1');
    expect(validateBaseUrl('http://127.0.0.1:8080/v1', 'openai')).toBe('http://127.0.0.1:8080/v1');
    expect(validateBaseUrl('http://[::1]:8080/v1', 'openai')).toBe('http://[::1]:8080/v1');
  });

  it('honours per-call output and model overrides', () => {
    const built = buildRequest(req({ maxOutputTokens: 1234 }), NO_ENV);
    expect(built.body.max_completion_tokens).toBe(1234);
  });
});

describe('supportsServerSideFallback', () => {
  it.each([
    ['claude-sonnet-5-5', true],
    ['claude-opus-5', true],
    ['claude-fable-5-2', true],
    ['claude-haiku-5-5', false],
    ['claude-sonnet-4-6', false],
    ['gpt-6-luna', false],
  ])('%s → %s', (model, expected) => {
    expect(supportsServerSideFallback(model)).toBe(expected);
  });
});

describe('parseResponse', () => {
  const ctx = { model: 'm', maxOutputTokens: 100 };

  it('OpenAI text and usage', () => {
    const parsed = parseResponse(
      'openai',
      { choices: [{ finish_reason: 'stop', message: { content: VALID } }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
      ctx,
    );
    expect(parsed).toEqual({ text: VALID, stopReason: 'stop', usage: { inputTokens: 10, outputTokens: 5 } });
  });

  it('OpenAI refusal, content filter, truncation and empty answers', () => {
    expect(() => parseResponse('openai', { choices: [{ message: { refusal: 'no' } }] }, ctx)).toThrow(/declined/);
    expect(() => parseResponse('openai', { choices: [{ finish_reason: 'content_filter', message: {} }] }, ctx)).toThrow(
      expect.objectContaining({ kind: 'refusal' }),
    );
    expect(() => parseResponse('openai', { choices: [{ finish_reason: 'length', message: { content: '{' } }] }, ctx)).toThrow(
      /Raise ai.maxOutputTokens/,
    );
    expect(() => parseResponse('openai', { choices: [] }, ctx)).toThrow(expect.objectContaining({ kind: 'empty' }));
    expect(() => parseResponse('openai', { error: { message: 'bad' } }, ctx)).toThrow('OpenAI API error: bad');
  });

  it('Anthropic skips thinking blocks and sums cache tokens into input', () => {
    const parsed = parseResponse(
      'anthropic',
      {
        stop_reason: 'end_turn',
        content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: VALID }],
        usage: { input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 5, output_tokens: 40 },
      },
      ctx,
    );
    expect(parsed.text).toBe(VALID);
    expect(parsed.usage).toEqual({ inputTokens: 125, outputTokens: 40 });
  });

  it('Anthropic refusal and max_tokens', () => {
    expect(() =>
      parseResponse('anthropic', { stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [] }, ctx),
    ).toThrow(/declined.*refusal: cyber/);
    expect(() =>
      parseResponse('anthropic', { stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"a"' }] }, ctx),
    ).toThrow(expect.objectContaining({ kind: 'truncated' }));
  });

  it('Gemini skips thought parts and reports thinking tokens as output', () => {
    const parsed = parseResponse(
      'gemini',
      {
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'plan', thought: true }, { text: VALID }] } }],
        usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 50, thoughtsTokenCount: 25 },
      },
      ctx,
    );
    expect(parsed.text).toBe(VALID);
    expect(parsed.usage).toEqual({ inputTokens: 300, outputTokens: 75 });
  });

  it('Gemini blocks, safety stops and truncation', () => {
    expect(() => parseResponse('gemini', { promptFeedback: { blockReason: 'SAFETY' } }, ctx)).toThrow(/blocked: SAFETY/);
    expect(() => parseResponse('gemini', { candidates: [{ finishReason: 'SAFETY' }] }, ctx)).toThrow(
      expect.objectContaining({ kind: 'refusal' }),
    );
    expect(() => parseResponse('gemini', { candidates: [{ finishReason: 'MAX_TOKENS' }] }, ctx)).toThrow(
      expect.objectContaining({ kind: 'truncated' }),
    );
    expect(() => parseResponse('gemini', { candidates: [{ content: { parts: [] } }] }, ctx)).toThrow(
      expect.objectContaining({ kind: 'empty' }),
    );
  });
});

describe('httpError', () => {
  const ctx = { provider: 'openai' as const, model: 'gpt-x', firstParty: true };

  it('maps statuses to kinds and retryability', () => {
    expect(httpError(401, '', ctx)).toMatchObject({ kind: 'auth', retryable: false, statusCode: 401 });
    expect(httpError(403, '', ctx).message).toContain('FRONTGUARD_OPENAI_KEY');
    expect(httpError(408, '', ctx)).toMatchObject({ kind: 'timeout', retryable: true });
    expect(httpError(429, '', ctx)).toMatchObject({ kind: 'rate_limit', retryable: true });
    expect(httpError(503, '', ctx)).toMatchObject({ kind: 'server', retryable: true });
  });

  it('distinguishes a missing default model from a missing configured one', () => {
    expect(httpError(404, '', { ...ctx, model: DEFAULT_AI_MODELS.openai }).message).toMatch(
      /Frontguard's default openai model .* Set ai.model/,
    );
    expect(httpError(404, '', ctx).message).toContain('Model "gpt-x" not found on openai (404). Check ai.model');
    expect(httpError(404, '', { ...ctx, firstParty: false }).message).toContain('and the custom base URL');
    // R-1431: the address is the likelier cause there, also for a default model.
    expect(httpError(404, '', { provider: 'anthropic', model: DEFAULT_AI_MODELS.anthropic, firstParty: false }).message).toContain('which ends in /v1 for most services');
  });

  it('summarizes HTML bodies and hints at unsupported request shapes on custom endpoints', () => {
    const html = `<html><body><h1>Bad</h1>${'<p>response_format is not supported</p>'.repeat(50)}</body></html>`;
    const err = httpError(400, html, { ...ctx, firstParty: false });
    expect(err.message).not.toContain('<p>');
    expect(err.message.length).toBeLessThan(500);
    expect(err.message).toContain('may not support the request shape');
    expect(httpError(400, '{"error":{"message":"bad field"}}', ctx).message).toBe('openai API error (400): bad field');
  });

  it('summarizeErrorBody caps long text', () => {
    expect(summarizeErrorBody('a'.repeat(1000), 10)).toBe(`${'a'.repeat(10)}…`);
  });
});

describe('callModel', () => {
  const ok = (content = VALID) =>
    new Response(
      JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }),
      { status: 200 },
    );

  it('returns text, usage and one ok record', async () => {
    const records: unknown[] = [];
    const res = await callModel(req({ label: 'analyze /' }), {
      fetchImpl: (async () => ok()) as unknown as typeof fetch,
      env: NO_ENV,
      onCall: (r) => records.push(r),
    });
    expect(res).toMatchObject({ text: VALID, structured: true, attempts: 1, usage: { inputTokens: 7, outputTokens: 3 } });
    expect(records).toEqual([
      expect.objectContaining({ label: 'analyze /', outcome: 'ok', attempts: 1, inputTokens: 7, outputTokens: 3 }),
    ]);
  });

  it('retries retryable failures with backoff and gives up after the budget', async () => {
    const fetchImpl = vi.fn(async () => new Response('busy', { status: 503 }));
    const sleep = vi.fn(async () => {});
    const retries: number[] = [];
    const records: Array<{ outcome: string; attempts: number; errorKind?: string }> = [];
    await expect(
      callModel(req(), {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        env: NO_ENV,
        retries: 2,
        backoffMs: 100,
        sleep,
        onRetry: (_e, n) => retries.push(n),
        onCall: (r) => records.push(r),
      }),
    ).rejects.toMatchObject({ kind: 'server' });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(retries).toEqual([1, 2]);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(records).toEqual([expect.objectContaining({ outcome: 'error', attempts: 3, errorKind: 'server' })]);
  });

  it('maps an abort to a retryable timeout with a hint', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new DOMException('aborted', 'AbortError');
    });
    await expect(
      callModel(req({ timeoutMs: 5 }), { fetchImpl: fetchImpl as unknown as typeof fetch, env: NO_ENV, retries: 0 }),
    ).rejects.toThrow(/timed out after 0s\. Raise ai.timeoutMs/);
  });

  it('aborts a hung request at timeoutMs', async () => {
    const fetchImpl = (async (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      })) as unknown as typeof fetch;
    await expect(callModel(req({ timeoutMs: 20 }), { fetchImpl, env: NO_ENV, retries: 0 })).rejects.toMatchObject({
      kind: 'timeout',
      statusCode: 408,
    });
  });

  it('reports network failures and non-JSON bodies', async () => {
    await expect(
      callModel(req(), {
        fetchImpl: (async () => {
          throw new TypeError('fetch failed');
        }) as unknown as typeof fetch,
        env: NO_ENV,
        retries: 0,
      }),
    ).rejects.toMatchObject({ kind: 'network', message: 'openai request failed: fetch failed' });

    await expect(
      callModel(req(), {
        fetchImpl: (async () => new Response('<html>ok</html>', { status: 200 })) as unknown as typeof fetch,
        env: NO_ENV,
        retries: 2,
      }),
    ).rejects.toMatchObject({ kind: 'invalid_output', retryable: false });
  });

  it('wraps unexpected errors thrown while handling a response', async () => {
    const res = { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: VALID } }] }) };
    Object.defineProperty(res, 'ok', {
      get() {
        throw new Error('boom');
      },
    });
    await expect(
      callModel(req(), { fetchImpl: (async () => res) as unknown as typeof fetch, env: NO_ENV, retries: 0 }),
    ).rejects.toBeInstanceOf(AIAnalysisError);
  });

  it('writes a redacted, image-free dump with 0700/0600 permissions when FRONTGUARD_DEBUG_AI=1', async () => {
    const parentDir = mkdtempSync(join(tmpdir(), 'fg-ai-dump-'));
    const dir = join(parentDir, 'ai');
    try {
      const big = new PNG({ width: 64, height: 48 });
      big.data.fill(90);
      const image = pageImages(PNG.sync.write(big), 'baseline').images[0];
      const secretKey = 'AIzaSyFakeSecretKeyValue1234567890';
      await callModel(
        req({
          provider: 'gemini',
          model: 'g',
          apiKey: secretKey,
          baseUrl: 'https://user:superpass@proxy.example/v1beta',
          images: [image],
          label: 'analyze /a b',
        }),
        {
          fetchImpl: (async () =>
            new Response(
              JSON.stringify({
                modelVersion: 'gemini-3.5-flash-lite',
                candidates: [{ content: { parts: [{ text: VALID }] } }],
              }),
              { status: 200 },
            )) as unknown as typeof fetch,
          env: { FRONTGUARD_DEBUG_AI: '1' } as NodeJS.ProcessEnv,
          debugDir: dir,
        },
      );
      const files = readdirSync(dir);
      expect(files).toHaveLength(1);
      const filePath = join(dir, files[0]);
      if (process.platform !== 'win32') {
        expect(statSync(dir).mode & 0o777).toBe(0o700);
        expect(statSync(filePath).mode & 0o777).toBe(0o600);
      }
      const text = readFileSync(filePath, 'utf8');
      expect(text).not.toContain(secretKey);
      expect(text).not.toContain('superpass');
      expect(text).toContain('https://REDACTED@proxy.example/v1beta/models/g:generateContent');
      expect(text).not.toContain(image.data.slice(0, 40));
      expect(text).toMatch(/<image 64x48 base64Bytes=\d+ sha256=[0-9a-f]{16}>/);
      const dump = JSON.parse(text);
      expect(dump).toMatchObject({
        label: 'analyze /a b',
        provider: 'gemini',
        model: 'gemini-3.5-flash-lite',
        requestedModel: 'g',
        attempt: 1,
        structured: false,
      });
      expect(dump.headers).toEqual(['Content-Type', 'x-goog-api-key']);
    } finally {
      rmSync(parentDir, { recursive: true, force: true });
    }
  });

  it('refuses to write debug dumps into a symlink directory', async () => {
    const parentDir = mkdtempSync(join(tmpdir(), 'fg-ai-sym-'));
    const realDir = join(parentDir, 'real');
    const linkDir = join(parentDir, 'link');
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(realDir);
      symlinkSync(realDir, linkDir);
      await callModel(req(), {
        fetchImpl: (async () => ok()) as unknown as typeof fetch,
        env: { FRONTGUARD_DEBUG_AI: '1' } as NodeJS.ProcessEnv,
        debugDir: linkDir,
      });
      expect(readdirSync(realDir)).toHaveLength(0);
    } finally {
      rmSync(parentDir, { recursive: true, force: true });
    }
  });

  it('passes redirect: "error" and fails closed without retrying on redirect errors', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe('error');
      const err = new TypeError('fetch failed');
      (err as { cause?: Error }).cause = new Error('unexpected redirect');
      throw err;
    });
    await expect(
      callModel(req(), {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        env: NO_ENV,
        retries: 2,
        backoffMs: 0,
      }),
    ).rejects.toMatchObject({ kind: 'config', retryable: false, message: expect.stringMatching(/redirect/i) });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('keeps the abort timer active across body reads and times out stalled streams', async () => {
    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: () => new Promise(() => {}),
    })) as unknown as typeof fetch;
    await expect(
      callModel(req({ timeoutMs: 25 }), { fetchImpl, env: NO_ENV, retries: 0 }),
    ).rejects.toMatchObject({ kind: 'timeout', statusCode: 408 });
  });

  it('enforces maxResponseBytes on streaming bodies and content-length headers', async () => {
    const bigBody = JSON.stringify({ choices: [{ message: { content: 'x'.repeat(2048) } }] });
    await expect(
      callModel(req({ maxResponseBytes: 256 }), {
        fetchImpl: (async () => new Response(bigBody, { status: 200 })) as unknown as typeof fetch,
        env: NO_ENV,
        retries: 2,
      }),
    ).rejects.toMatchObject({ kind: 'invalid_output', retryable: false, message: expect.stringMatching(/size limit/i) });
  });

  it('honors bounded Retry-After headers on 429 and 503 retries', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls++;
      if (calls === 1) {
        return new Response('slow down', { status: 429, headers: { 'Retry-After': '3' } });
      }
      return ok();
    });
    const sleep = vi.fn(async () => {});
    const res = await callModel(req(), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: NO_ENV,
      retries: 1,
      backoffMs: 500,
      sleep,
    });
    expect(res.attempts).toBe(2);
    expect(sleep).toHaveBeenCalledWith(3000);
    expect(parseRetryAfterMs(new Headers({ 'Retry-After': '9999' }), 0, 60_000)).toBe(60_000);
    expect(parseRetryAfterMs(new Headers({ 'Retry-After': 'Wed, 21 Oct 2015 07:28:00 GMT' }), Date.parse('Wed, 21 Oct 2015 07:27:55 GMT'))).toBe(5000);
  });

  it('records actual returned data.model in ModelResponse and onCall (e.g. Anthropic fallback)', async () => {
    const records: Array<{ model: string }> = [];
    const res = await callModel(
      req({ provider: 'anthropic', model: 'claude-sonnet-5-5', allowFallback: true }),
      {
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              model: 'claude-opus-5-20260701',
              stop_reason: 'end_turn',
              content: [{ type: 'text', text: VALID }],
              usage: { input_tokens: 10, output_tokens: 5 },
            }),
            { status: 200 },
          )) as unknown as typeof fetch,
        env: NO_ENV,
        onCall: (r) => records.push(r),
      },
    );
    expect(res.model).toBe('claude-opus-5-20260701');
    expect(records[0]?.model).toBe('claude-opus-5-20260701');
  });

  it('redacts secrets in error bodies, error messages, and URL userinfo', async () => {
    const geminiKey = 'AIzaSyTestSecretKey1234567890abcd';
    const err = httpError(400, `{"error":{"message":"bad key ${geminiKey} and Bearer fg_live_secret_token_12345"}}`, {
      provider: 'gemini',
      model: 'g',
      firstParty: true,
      literalSecret: geminiKey,
    });
    expect(err.message).not.toContain(geminiKey);
    expect(err.message).not.toContain('fg_live_secret_token_12345');
    expect(redactSecrets('https://alice:hunter2@proxy.example/v1?key=abc&x=1')).toBe(
      'https://REDACTED@proxy.example/v1?key=REDACTED&x=1',
    );
    expect(redactUrl('https://alice:hunter2@proxy.example/v1?key=abc')).toBe(
      'https://REDACTED@proxy.example/v1?key=REDACTED',
    );
    expect(redactSecrets('{"url":"https://acme.com","to":"hi@acme.com"}')).toBe('{"url":"https://acme.com","to":"hi@acme.com"}');
  });
});

describe('parseModelJson', () => {
  it('structured mode accepts plain JSON only', () => {
    expect(parseModelJson(VALID, { structured: true })).toMatchObject({ classification: 'intentional' });
    expect(() => parseModelJson('```json\n{}\n```', { structured: true })).toThrow(/despite the response schema/);
  });

  it('tolerant mode strips fences and prose', () => {
    expect(parseModelJson('Sure:\n```json\n{"a":1}\n```\nThanks', { structured: false })).toEqual({ a: 1 });
    expect(parseModelJson('{"a":1} trailing note', { structured: false })).toEqual({ a: 1 });
    expect(() => parseModelJson('no json here', { structured: false, provider: 'x' })).toThrow(
      'x response did not contain a JSON object',
    );
    expect(() => parseModelJson('[1,2]', { structured: true })).toThrow(/not an object/);
  });
});

describe('validateClassification', () => {
  it('validates enums and explanation, clamps confidence, drops empty fixes', () => {
    expect(validateClassification(JSON.parse(VALID), 'p')).toEqual({
      classification: 'intentional',
      explanation: 'Theme changed',
      severity: 'info',
      confidence: 0.8,
    });
    expect(() => validateClassification({ classification: 'oops' }, 'p')).toThrow('Invalid classification');
    expect(() => validateClassification({ classification: 'regression', severity: 'high' }, 'p')).toThrow(
      'Invalid severity',
    );
    expect(() =>
      validateClassification({ classification: 'regression', severity: 'info', explanation: ' ' }, 'p'),
    ).toThrow('Missing or empty explanation');
    expect(clampConfidence(7)).toBe(1);
    expect(clampConfidence(-1)).toBe(0);
    expect(clampConfidence('x')).toBe(0.5);
    expect(clampConfidence(null)).toBe(0.5);
  });
});

describe('images', () => {
  // Small images with small limits: same arithmetic as 1600×12000 → 800×2500
  // under the defaults, without encoding tens of megabytes in a unit test.
  const page = (width: number, height: number, bands: Array<[top: number, rows: number]> = []): Buffer => {
    const png = new PNG({ width, height, fill: true });
    png.data.fill(255);
    for (const [top, rows] of bands) png.data.fill(0, top * width * 4, (top + rows) * width * 4);
    for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255;
    return PNG.sync.write(png);
  };
  const hasBlack = (data: string): boolean => {
    const png = PNG.sync.read(Buffer.from(data, 'base64'));
    for (let i = 0; i < png.data.length; i += 4) if (png.data[i] === 0) return true;
    return false;
  };

  it('sends a page that fits whole, scaled to the width limit', () => {
    const set = comparisonImages(page(1600, 1200), page(1600, 1200, [[1100, 20]]));
    expect(set.view).toBeUndefined();
    expect(set.images.map((i) => [i.label, i.width, i.height])).toEqual([
      ['baseline', 800, 600],
      ['current', 800, 600],
    ]);
  });

  it('crops a tall page around the change, wherever it is, at full detail', () => {
    const before = page(375, 9000);
    const after = page(375, 9000, [[7000, 40]]);
    const { images, view } = comparisonImages(before, after, after);
    expect(view).toEqual({ top: 5820, bottom: 8220, pageHeight: 9000 });
    expect(images.map((i) => [i.width, i.height])).toEqual([
      [375, 2400],
      [375, 2400],
      [375, 2400],
    ]);
    expect(images.map((i) => hasBlack(i.data))).toEqual([false, true, true]);
  });

  it('starts just above a change that is taller than one image', () => {
    const { view } = comparisonImages(page(375, 9000), page(375, 9000, [[1000, 5000]]));
    expect(view).toEqual({ top: 920, bottom: 3320, pageHeight: 9000 });
  });

  it('keeps part of the shorter page in view when the page grew', () => {
    const { images, view } = comparisonImages(page(375, 3000), page(375, 5000));
    expect(view).toEqual({ top: 2600, bottom: 5000, pageHeight: 5000 });
    expect(images[0].height).toBe(400);
  });

  it('keeps hairlines when it scales down', () => {
    const { images } = pageImages(page(1600, 100, [[50, 1]]), 'x');
    const png = PNG.sync.read(Buffer.from(images[0].data, 'base64'));
    expect(png.data[25 * 800 * 4]).toBeLessThan(140);
  });

  it('splits a tall page into parts and says when some of it is left out', () => {
    const three = pageImages(page(375, 6000), 'screenshot');
    expect(three.images.map((i) => [i.label, i.height])).toEqual([
      ['screenshot part 1 of 3', 2400],
      ['screenshot part 2 of 3', 2400],
      ['screenshot part 3 of 3', 1200],
    ]);
    expect(three.view).toBeUndefined();
    const huge = pageImages(page(375, 12_000), 'screenshot');
    expect(huge.images).toHaveLength(4);
    expect(describeView(huge.view!)).toBe('rows 0 to 9,600 of a page 12,000 px tall');
    expect(withViewNote('Fine.', huge.view)).toBe('Fine. (The AI saw rows 0 to 9,600 of a page 12,000 px tall.)');
    expect(withViewNote('Fine.', undefined)).toBe('Fine.');
  });

  it('elides inline images and redacts URL keys', () => {
    const elided = elideImages({ source: { data: IMG.data.repeat(20) }, image_url: { url: `data:image/png;base64,${IMG.data}` } }) as {
      source: { data: string };
      image_url: { url: string };
    };
    expect(elided.source.data).toMatch(/^<image /);
    expect(elided.image_url.url).toMatch(/^<image 10x10 /);
    expect(redactUrl('https://x/y?alt=1&key=abc&z=2')).toBe('https://x/y?alt=1&key=REDACTED&z=2');
  });
});

describe('resolveApiKey', () => {
  it('prefers FRONTGUARD_* and falls back to the vendor variable', () => {
    expect(resolveApiKey('gemini', { FRONTGUARD_GEMINI_KEY: ' a ', GEMINI_API_KEY: 'b' } as NodeJS.ProcessEnv)).toBe('a');
    expect(resolveApiKey('gemini', { GEMINI_API_KEY: 'b' } as NodeJS.ProcessEnv)).toBe('b');
    expect(resolveApiKey('openai', NO_ENV, 'http://localhost:11434/v1'), 'a model on this computer').toBeTruthy();
    expect(resolveApiKey('openai', { FRONTGUARD_OPENAI_BASE_URL: 'http://127.0.0.1:8000' } as NodeJS.ProcessEnv)).toBeTruthy();
    expect(resolveApiKey('openai', { OPENAI_API_KEY: 'b' } as NodeJS.ProcessEnv, 'http://localhost:1')).toBe('b');
    expect(() => resolveApiKey('openai', NO_ENV, 'https://localhost.example.com')).toThrow('No API key found');
    expect(() => resolveApiKey('anthropic', NO_ENV)).toThrow(
      expect.objectContaining({ kind: 'config', message: expect.stringContaining('FRONTGUARD_ANTHROPIC_KEY') }),
    );
  });
});

describe('settings stated on every first-party request', () => {
  it.each([
    ['openai', 'gpt-6-luna', 'medium'],
    ['openai', 'gpt-4.1-mini', undefined],
    ['anthropic', 'claude-sonnet-5-5', 'high'],
    ['anthropic', 'claude-sonnet-5-6', 'medium'],
    ['anthropic', 'claude-haiku-4-5', undefined],
    ['gemini', 'gemini-3.5-flash-lite', 'minimal'],
    ['gemini', 'gemini-3.5-pro', undefined],
  ] as const)('%s %s uses effort %s', (provider, model, effort) => {
    expect(effortFor(provider, model)).toBe(effort);
  });

  it('puts effort where each provider reads it, and sends none to custom endpoints', () => {
    const body = (provider: ModelRequest['provider'], model: string, baseUrl?: string) =>
      buildRequest(req({ provider, model, baseUrl }), {}).body as Record<string, any>;
    expect(body('openai', 'gpt-6-luna').reasoning_effort).toBe('medium');
    expect(body('anthropic', 'claude-sonnet-5-5').output_config).toMatchObject({ effort: 'high', format: { type: 'json_schema' } });
    expect(body('gemini', 'gemini-3.5-flash-lite').generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'minimal' });
    expect(body('openai', 'gpt-6-luna', 'https://proxy.example/v1')).not.toHaveProperty('reasoning_effort');
    expect(body('anthropic', 'claude-sonnet-5-5', 'https://proxy.example/v1')).not.toHaveProperty('output_config');
  });

  it('tells Gemini not to store the screenshots', () => {
    expect(buildRequest(req({ provider: 'gemini', model: 'gemini-3.5-flash-lite' }), {}).body.store).toBe(false);
  });
});

describe('an Anthropic answer that fails its schema', () => {
  const reply = (stop_reason: string, text: string) =>
    new Response(JSON.stringify({ model: 'm', stop_reason, content: [{ type: 'text', text }], usage: {} }), { status: 200 });

  it('is thrown away and asked for again', async () => {
    const replies = [reply('schema_enforcement_failed', '{"classification":'), reply('end_turn', '{"ok":true}')];
    const result = await callModel(req({ provider: 'anthropic', model: 'claude-sonnet-5-6' }), {
      fetchImpl: (async () => replies.shift()!) as typeof fetch,
      sleep: async () => {},
      env: {},
    });
    expect(result).toMatchObject({ text: '{"ok":true}', attempts: 2 });
  });

  it('is reported when it keeps failing', async () => {
    await expect(
      callModel(req({ provider: 'anthropic', model: 'claude-sonnet-5-6' }), {
        fetchImpl: (async () => reply('schema_enforcement_failed', '{}')) as typeof fetch,
        sleep: async () => {},
        env: {},
      }),
    ).rejects.toMatchObject({ kind: 'invalid_output' });
  });
});
