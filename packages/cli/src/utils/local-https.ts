/**
 * Dev servers with `https`. Nobody signs their certificate, so a browser and Node both
 * refuse it. On this machine there is nobody in between, so it is accepted there, and only there.
 *
 * @module utils/local-https
 */

import { get } from 'node:https';
import { reachableUrl } from './docker-host.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0']);

export function isLocalHttps(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname } = new URL(url);
  // In the container the dev server of this machine has another name.
  return protocol === 'https:' && (LOCAL_HOSTS.has(hostname) || hostname === new URL(reachableUrl('https://localhost')).hostname);
}

/** For `browser.newContext`: what it takes to open `url`. */
export function certificateOptions(url: string): { ignoreHTTPSErrors?: true } {
  return isLocalHttps(url) ? { ignoreHTTPSErrors: true } : {};
}

/** `fetch` for a GET that also reads from such a server. */
export function fetchFrom(url: string, options: { signal?: AbortSignal } = {}): Promise<Response> {
  if (!isLocalHttps(url)) return fetch(url, options);
  return new Promise((resolve, reject) => {
    get(url, { rejectUnauthorized: false, signal: options.signal }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve(new Response(chunks.length > 0 ? Buffer.concat(chunks) : null, { status: res.statusCode })));
    }).on('error', reject);
  });
}
