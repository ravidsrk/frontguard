/**
 * Ordered schema migrations registry (DM-1).
 *
 * Production code iterates {@link MIGRATIONS} in version order. To add a
 * migration (DM-2, DM-3, SEC-4, …):
 * 1. Add `migrations/NNN-description.ts` exporting a {@link Migration} constant
 *    with additive DDL in `sql` and the statements that undo it in `down`.
 * 2. Import and append it below in numeric order.
 * 3. Make the same change in `schema.sql` and `schema.ts`.
 *
 * @module db/migrations
 */

import { migration001Baseline } from './001-baseline.js';
import { migration002CascadeTeamUsage } from './002-cascade-team-usage.js';
import { migration003OptimisticConcurrencyInvitationExpiry } from './003-optimistic-concurrency-invitation-expiry.js';
import { migration004MonitorLease } from './004-monitor-lease.js';
import { migration005BackgroundFailures } from './005-background-failures.js';
import { migration006MonitorProjectId } from './006-monitor-project-id.js';
import { migration007AccountWriteLocks } from './007-account-write-locks.js';
import { migration008PendingRunUpdates } from './008-pending-run-updates.js';
import { migration009MeteringBillingMonitorRunId } from './009-metering-billing-monitor-run-id.js';
import { migration010RunJobsAndIndexes } from './010-run-jobs-and-indexes.js';
import { migration011RunIdentityAndTeamUsage } from './011-run-identity-and-team-usage.js';
import type { Migration } from './types.js';

export type { Migration } from './types.js';

/**
 * Production migrations in apply order. Only pending versions are run; applied
 * versions are recorded in `schema_migrations`.
 */
export const MIGRATIONS: readonly Migration[] = [
  migration001Baseline,
  migration002CascadeTeamUsage,
  migration003OptimisticConcurrencyInvitationExpiry,
  migration004MonitorLease,
  migration005BackgroundFailures,
  migration006MonitorProjectId,
  migration007AccountWriteLocks,
  migration008PendingRunUpdates,
  migration009MeteringBillingMonitorRunId,
  migration010RunJobsAndIndexes,
  migration011RunIdentityAndTeamUsage,
];
