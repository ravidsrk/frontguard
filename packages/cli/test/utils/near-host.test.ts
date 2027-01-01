import { expect, it } from 'vitest';
import { isNearHost } from '../../src/utils/local-https.js';

it('knows the servers that this machine or this job started', () => {
  const near = ['localhost', 'app.localhost', 'web', 'host.docker.internal', '10.0.0.5', '192.168.1.2', '172.20.0.3', '[::1]', '[fd00::1]'];
  const far = ['example.com', 'shop.internal', 'web.example.com', '172.32.0.1', '11.0.0.1', '10.example.com', 'preview.vercel.app', '[2606:4700::1]'];
  expect(near.filter((host) => !isNearHost(host))).toEqual([]);
  expect(far.filter(isNearHost)).toEqual([]);
});
