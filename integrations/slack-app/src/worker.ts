/**
 * What Cloudflare starts. The runtime refuses a Worker whose entry exports anything but functions and handlers,
 * and `index.ts` also exports texts.
 */
export { default } from './index.js';
