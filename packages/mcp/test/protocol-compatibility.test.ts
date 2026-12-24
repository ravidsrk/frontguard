import { spawn } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createServer,
  MCP_REGISTRY_NAME,
} from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(here, '..');
const repoRoot = resolve(packageRoot, '..', '..');

/** The built server as a client starts it: a child process on stdio. */
const SERVER_ENTRY = join(packageRoot, 'dist', 'index.js');

type Negotiation = 'legacy' | 'auto' | { pin: string };

async function connectToBuiltServer(mode: Negotiation) {
  const client = new Client(
    { name: 'contract-client', version: '1.0.0' },
    { versionNegotiation: { mode } },
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [SERVER_ENTRY],
      env: serverEnv(),
      stderr: 'ignore',
    }),
  );
  return { client, close: () => client.close() };
}

function serverEnv(): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    FRONTGUARD_API_URL: process.env.FRONTGUARD_API_URL!,
    FRONTGUARD_API_KEY: process.env.FRONTGUARD_API_KEY!,
    FRONTGUARD_MCP_WRITES: '1',
  };
}

interface RawReply {
  id?: number;
  result?: Record<string, unknown>;
  error?: { code: number };
}

/** Write JSON-RPC lines to the server and collect one reply per request. */
async function rawExchange(requests: Array<{ id: number }>): Promise<Map<number, RawReply>> {
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    env: serverEnv(),
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const replies = new Map<number, RawReply>();
  try {
    for (const request of requests) child.stdin.write(`${JSON.stringify(request)}\n`);
    for await (const line of createInterface({ input: child.stdout })) {
      const reply = JSON.parse(line) as RawReply;
      if (reply.id !== undefined) replies.set(reply.id, reply);
      if (replies.size === requests.length) break;
    }
  } finally {
    child.kill();
  }
  return replies;
}

describe('MCP protocol compatibility & registry packaging (#310)', () => {
  let reportDir: string;
  const savedEnv = { ...process.env };
  let api: Server;

  beforeEach(async () => {
    reportDir = mkdtempSync(join(tmpdir(), 'frontguard-mcp-310-'));
    mkdirSync(reportDir, { recursive: true });
    const sampleRun = {
      id: 'run_pr42',
      status: 'completed' as const,
      url: 'https://shop.example.com',
      routes: [{ path: '/pricing' }],
      viewports: [1440],
      browsers: ['chromium'],
      threshold: 0.01,
      createdAt: '2026-06-10T10:00:00.000Z',
      completedAt: '2026-06-10T10:00:42.000Z',
      duration: 42_000,
      baselinesApproved: false,
      reportUrl: 'https://your-frontguard-api.example.com/v1/reports/run_pr42',
      github: { owner: 'acme', repo: 'shop', prNumber: 42, commitSha: 'abc1234' },
      results: [
        {
          route: '/pricing',
          viewport: 1440,
          browser: 'chromium',
          status: 'regression',
          diffPercentage: 0.0325,
          classification: 'regression',
          timestamp: '2026-06-10T10:00:20.000Z',
          suggestedFix: {
            fixType: 'css',
            category: 'spacing-fix',
            patch: '.cta-btn { margin-left: 0; }',
            confidence: 0.9,
            explanation: 'Reset CTA left margin',
            target: '.cta-btn',
          },
          clusters: [
            {
              id: 1,
              bbox: { x: 100, y: 200, width: 120, height: 44 },
              targetSelector: '.cta-btn',
            },
          ],
        },
      ],
      horizontalOverflow: [
        {
          route: '/pricing',
          viewport: 1440,
          browser: 'chromium',
          innerWidth: 1440,
          scrollWidth: 1480,
          flagged: true,
          elements: [{ selector: '.cta-btn', overflowPx: 40 }],
        },
      ],
    };

    api = createHttpServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'GET' && path === '/v1/runs') {
        return send(200, { runs: [sampleRun], total: 1 });
      }
      if (req.method === 'GET' && path === '/v1/runs/run_pr42') return send(200, sampleRun);
      if (req.method === 'POST' && /^\/v1\/baselines\/.+\/approve$/.test(path)) {
        return send(200, { approved: true, runId: 'run_pr42' });
      }
      return send(404, { error: 'Not found' });
    });
    await new Promise<void>((ready) => api.listen(0, '127.0.0.1', ready));

    delete process.env.FRONTGUARD_LOCAL_REPORT;
    process.env.FRONTGUARD_API_URL = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    process.env.FRONTGUARD_API_KEY = 'fg_live_test_310';
    process.env.FRONTGUARD_MCP_WRITES = '1';
  });

  afterEach(async () => {
    await new Promise((done) => api.close(done));
    process.env = { ...savedEnv };
    rmSync(reportDir, { recursive: true, force: true });
  });

  it('criterion 1: all 8 tools answer a 2025-11-25 and a 2026-07-28 client with outputSchema, structuredContent and the same JSON as text', async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [
      { name: 'list_regressions', args: { pr_id: 42 } },
      { name: 'list_horizontal_overflow', args: { run_id: 'run_pr42' } },
      { name: 'get_suggested_fix', args: { diff_id: 'run_pr42:/pricing:1440' } },
      { name: 'recent_runs', args: {} },
      {
        name: 'inspect_diff_cluster_dom',
        args: { diff_id: 'run_pr42:/pricing:1440', cluster_id: 1 },
      },
      {
        name: 'verify_css_patch',
        args: {
          diff_id: 'run_pr42:/pricing:1440',
          target_selector: '.cta-btn',
          css_patch: '.cta-btn { margin-left: 0; }',
        },
      },
      {
        name: 'accept_baseline',
        args: { run_id: 'run_pr42', confirm_all_regressions_reviewed: true },
      },
      { name: 'promote_baseline', args: { run_id: 'run_pr42', confirm_reviewed: true } },
    ];

    for (const [mode, version] of [
      ['legacy', '2025-11-25'],
      ['auto', '2026-07-28'],
      [{ pin: '2026-07-28' }, '2026-07-28'],
    ] as const) {
      const { client, close } = await connectToBuiltServer(mode);
      try {
        expect(client.getNegotiatedProtocolVersion()).toBe(version);
        expect(client.getServerVersion()).toMatchObject({ name: '@frontguard/mcp' });
        expect(client.getInstructions()).toContain('UNTRUSTED');

        const listed = await client.listTools();
        expect(listed.tools.map((tool) => tool.name).sort()).toEqual(
          calls.map((call) => call.name).sort(),
        );
        for (const tool of listed.tools) expect(tool.outputSchema).toBeDefined();

        for (const call of calls) {
          const result = await client.callTool({ name: call.name, arguments: call.args });
          expect(result.isError, call.name).not.toBe(true);
          expect(result.structuredContent).toBeDefined();
          const textBlock = (result.content as Array<{ type: string; text?: string }>)[0];
          expect(textBlock?.type).toBe('text');
          expect(JSON.parse(textBlock.text!)).toEqual(result.structuredContent);
        }
      } finally {
        await close();
      }
    }
  });

  it('answers raw 2026-07-28 requests as the specification asks', async () => {
    const meta = (version: string) => ({
      'io.modelcontextprotocol/protocolVersion': version,
      'io.modelcontextprotocol/clientCapabilities': {},
      'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '1.0.0' },
    });
    const replies = await rawExchange([
      { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: meta('2026-07-28') } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: meta('2026-07-28') } },
    ]);
    // A client that opens with a version nobody speaks is told so.
    const refused = await rawExchange([
      { jsonrpc: '2.0', id: 3, method: 'tools/list', params: { _meta: meta('1900-01-01') } },
    ]);

    expect(replies.get(1)?.result).toMatchObject({
      resultType: 'complete',
      supportedVersions: expect.arrayContaining(['2026-07-28']),
      capabilities: { tools: expect.anything() },
      ttlMs: expect.any(Number),
      cacheScope: expect.any(String),
    });
    expect(replies.get(2)?.result).toMatchObject({
      resultType: 'complete',
      ttlMs: 3_600_000,
      cacheScope: 'public',
    });
    expect(refused.get(3)?.error?.code).toBe(-32022);
  });

  it('criterion 2: tools/list order is identical across runs', async () => {
    const orders: string[][] = [];
    for (let i = 0; i < 3; i++) {
      const server = createServer();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'order-check', version: '1.0.0' });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const { tools } = await client.listTools();
      orders.push(tools.map((t) => t.name));
      await client.close();
      await server.close();
    }

    expect(orders[0]).toEqual([
      'list_regressions',
      'list_horizontal_overflow',
      'get_suggested_fix',
      'accept_baseline',
      'recent_runs',
      'inspect_diff_cluster_dom',
      'verify_css_patch',
      'promote_baseline',
    ]);
    expect(orders[1]).toEqual(orders[0]);
    expect(orders[2]).toEqual(orders[0]);
  });

  it('criterion 3: package.json, server.json, and release.yml carry matching version and MCP Registry metadata', () => {
    const rootVersion = readFileSync(join(repoRoot, 'VERSION'), 'utf8').trim();
    const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
      version: string;
      mcpName: string;
      files: string[];
    };
    const serverJson = JSON.parse(readFileSync(join(packageRoot, 'server.json'), 'utf8')) as {
      name: string;
      version: string;
      packages: Array<{ identifier: string; version: string }>;
    };
    const releaseYml = readFileSync(join(repoRoot, '.github/workflows/release.yml'), 'utf8');

    expect(pkg.mcpName).toBe(MCP_REGISTRY_NAME);
    expect(pkg.version).toBe(rootVersion);
    expect(pkg.files).toContain('server.json');

    expect(serverJson.name).toBe(MCP_REGISTRY_NAME);
    expect(serverJson.version).toBe(rootVersion);
    expect(serverJson.packages[0]?.identifier).toBe('@frontguard/mcp');
    expect(serverJson.packages[0]?.version).toBe(rootVersion);

    expect(releaseYml).toContain('Publish MCP Registry entry (server.json)');
    expect(releaseYml).toContain('mcp-publisher');
    expect(releaseYml).toContain('packages/mcp/server.json');
  });
});
