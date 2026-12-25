/**
 * Rules shared by the in-memory and D1 account-erasure paths.
 */

/** Why an erasure attempt left the account in place. */
export type ErasureBlockReason = 'sole-owner' | 'blob-delete-failed';

/** Why a monitor that goes over to a team without a paid plan is off. Nobody starts to pay for it by that. */
export const STOPPED_WITH_ACCOUNT = 'Monitor owner deleted their account and the team has no paid plan; monitor disabled.';

/**
 * Which objects in the folder of an erased account stay: the images of the runs that go over to the team.
 * What the person uploaded to a run goes.
 */
export const keepsImagesOf = (keptRuns: ReadonlySet<string>) => (key: string): boolean => {
  const [, runId, folder] = key.split('/');
  return keptRuns.has(runId!) && folder !== 'attachments';
};

/** One team membership, enough to decide whether erasure would strand a team. */
export interface ErasureMembership {
  teamId: string;
  userId: string;
  role: string;
}

/**
 * True when `userId` is the only owner of a team that still has another member.
 * Erasure must stop so that team still has someone who can grant `owner`.
 */
export function erasureBlockedBySoleOwnership(
  userId: string,
  memberships: readonly ErasureMembership[],
): boolean {
  const byTeam = new Map<string, ErasureMembership[]>();
  for (const membership of memberships) {
    const rows = byTeam.get(membership.teamId);
    if (rows) rows.push(membership);
    else byTeam.set(membership.teamId, [membership]);
  }
  for (const rows of byTeam.values()) {
    const self = rows.find((row) => row.userId === userId);
    if (!self || self.role !== 'owner') continue;
    const ownerCount = rows.filter((row) => row.role === 'owner').length;
    const hasSomeoneElse = rows.some((row) => row.userId !== userId);
    if (ownerCount === 1 && hasSomeoneElse) return true;
  }
  return false;
}
