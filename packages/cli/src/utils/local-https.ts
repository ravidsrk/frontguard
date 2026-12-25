/**
 * Dev servers with `https`. Nobody signs their certificate, so a browser and Node both
 * refuse it. On this machine there is nobody in between, so it is accepted there, and only there.
 *
 * @module utils/local-https
 */

import { lookup } from 'node:dns';
import { get as getHttp, type IncomingMessage } from 'node:http';
import { get, type RequestOptions } from 'node:https';
import { reachableUrl } from './docker-host.js';
import { decoded } from './redact.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0']);

/** True for a name of this machine. Every name below `localhost` is one. */
export function isLocalHost(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname) || hostname.endsWith('.localhost');
}

/** Also true for a server that only this machine or its network can reach, such as `web` in Docker Compose. */
export function isNearHost(hostname: string): boolean {
  return isLocalHost(hostname) || /^[^.:]+$|\.(?:local|internal)$|^(?:127|10|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))\.[\d.]+$|^\[(?:f[cd]|fe[89ab])[\da-f]*:/.test(hostname);
}

export function isLocalHttps(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname } = new URL(url);
  // In the container the dev server of this machine has another name.
  return protocol === 'https:' && (isLocalHost(hostname) || hostname === new URL(reachableUrl('https://localhost')).hostname);
}

/** For `browser.newContext`: what it takes to open `url`. */
export function certificateOptions(url: string): { ignoreHTTPSErrors?: true } {
  return isLocalHttps(url) ? { ignoreHTTPSErrors: true } : {};
}

/** Browsers know that `shop.localhost` is this machine. The system that Node asks often does not. */
const lookupLocal: typeof lookup = ((_name: string, ...rest: [never, never]) => lookup('localhost', ...rest)) as never;

/**
 * `fetch` for a GET that also reads from such a server, and signs in with the name and password of an
 * address such as `https://me:secret@staging.example.com`, as a browser does.
 */
export async function fetchFrom(address: string, options: { signal?: AbortSignal } = {}): Promise<Response> {
  let { url, headers } = signedIn(address);
  for (let hops = 0; ; hops++) {
    const response = await fetchOnce(url, headers, options.signal);
    const next = [301, 302, 303, 307, 308].includes(response.status) && response.headers.get('location');
    if (!next) return Object.defineProperty(response, 'url', { value: url });
    if (hops === 20) throw new Error(`${url} redirects too many times`);
    await response.body?.cancel();
    const target = new URL(next, url);
    // The login is for this host only.
    headers = { ...(target.origin === new URL(url).origin ? headers : {}), ...signedIn(target.href).headers };
    url = signedIn(target.href).url;
  }
}

/** The address without its name and password, which `fetch` refuses, and the headers that they stand for. */
export function signedIn(address: string): { url: string; headers: Record<string, string> } {
  const url = new URL(address);
  const { username, password } = url;
  const headers: Record<string, string> = { accept: '*/*' };
  if (!username && !password) return { url: address, headers };
  const login = [username, password].map(decoded).join(':');
  headers.authorization = `Basic ${Buffer.from(login).toString('base64')}`;
  url.username = '';
  url.password = '';
  return { url: url.href, headers };
}

function headersOf({ headers }: IncomingMessage): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(', ') : (value ?? '')]));
}

function fetchOnce(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<Response> {
  const { hostname, protocol } = new URL(url);
  const isNamed = hostname.endsWith('.localhost');
  if (!isNamed && !isLocalHttps(url)) return fetch(url, { headers, redirect: 'manual', ...(signal ? { signal } : {}) });
  const open = protocol === 'https:' ? get : getHttp;
  return new Promise((resolve, reject) => {
    open(url, { headers, rejectUnauthorized: false, signal, ...(isNamed && { lookup: lookupLocal }) } as RequestOptions, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve(new Response(chunks.length > 0 ? Buffer.concat(chunks) : null, { status: res.statusCode, headers: headersOf(res) })));
    }).on('error', reject);
  });
}
