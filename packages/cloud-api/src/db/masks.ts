/**
 * Ignore-region masks (Task 15.5).
 *
 * A saved rectangle on one route and viewport of a project or site that visual diff
 * comparisons should ignore. Painted in the diff viewer; persists across runs.
 *
 * @module db/masks
 */

/** A saved ignore-region rectangle. Coordinates are in image pixels. */
export interface IgnoreMask {
  id: string;
  userId: string;
  route: string;
  viewport: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Optional human label (e.g. "live timestamp"). */
  label?: string;
  createdAt: string;
  /**
   * What it belongs to, as named by `runIdentity`: a registered project, where it applies to
   * the whole team, or a repository or site of its owner. Regions saved before December 2026
   * have none and apply to every site of their owner.
   */
  scope?: string;
}

/** Storage operations for masks (implemented by both stores). */
export interface MaskStore {
  createMask(m: IgnoreMask): Promise<void>;
  /** The regions this user saved. */
  listMasks(userId: string): Promise<IgnoreMask[]>;
  /** The regions this user can see: their own, and those in projects of their teams. */
  listVisibleMasks(userId: string): Promise<IgnoreMask[]>;
  /** The regions a run of this user skips on these routes at these widths. `scope` is the run's identity. */
  listMasksForTargets(userId: string, routes: readonly string[], viewports: readonly number[], scope?: string): Promise<IgnoreMask[]>;
  deleteMask(id: string, userId: string): Promise<boolean>;
}
