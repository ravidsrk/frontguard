/**
 * This folder has copies of files in packages/cli/src, because the container image of the API is built from
 * this package alone. Do not edit them here: change the CLI and copy the file. test/page-addresses.test.ts
 * fails when they differ. Only this file is our own, with the parts of the CLI's types that they use.
 *
 * @module cli/core/types
 */

export interface Route {
  path: string;
  /** What to open, when `path` leaves out a secret such as `?token=`. Never print or save it. */
  address?: string;
  lastSlash?: boolean;
  label?: string;
  discoveredVia?: string;
}

export type RouteEntry = string | Route;
