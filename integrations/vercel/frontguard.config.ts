/**
 * What the Vercel integration can configure about a run.
 *
 * This file documents the shape. The integration does not read it from a
 * repository: whoever deploys the Worker sets `FRONTGUARD_ROUTES`, a
 * comma-separated list such as "/,/about,/pricing", for all its projects.
 * Viewports, browsers and the threshold are the defaults of the Cloud API.
 */
export interface FrontguardVercelConfig {
  /** Routes to test on each preview deployment. */
  routes: string[];
}

export default {
  routes: ['/', '/about', '/pricing'],
} satisfies FrontguardVercelConfig;
