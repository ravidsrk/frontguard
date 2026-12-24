/**
 * Dev servers with `https`. Nobody signs their certificate, so a browser and Node both
 * refuse it. On this machine there is nobody in between, so it is accepted there, and only there.
 *
 * @module utils/local-https
 */

import { lookup } from 'node:dns';
import { get as getHttp } from 'node:http';
import { get, type RequestOptions } from 'node:https';
import { reachableUrl } from './docker-host.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0']);

/** True for a name of this machine. Every name below `localhost` is one. */
export function isLocalHost(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname) || hostname.endsWith('.localhost');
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

/** `fetch` for a GET that also reads from such a server. */
export function fetchFrom(url: string, options: { signal?: AbortSignal } = {}): Promise<Response> {
  const { hostname, protocol } = new URL(url);
  const isNamed = hostname.endsWith('.localhost');
  if (!isNamed && !isLocalHttps(url)) return fetch(url, options);
  const open = protocol === 'https:' ? get : getHttp;
  return new Promise((resolve, reject) => {
    open(url, { headers: { accept: '*/*' }, rejectUnauthorized: false, signal: options.signal, ...(isNamed && { lookup: lookupLocal }) } as RequestOptions, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve(new Response(chunks.length > 0 ? Buffer.concat(chunks) : null, { status: res.statusCode })));
    }).on('error', reject);
  });
}
