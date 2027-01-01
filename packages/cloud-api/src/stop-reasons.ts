/** Why Frontguard turned a monitor off, as its channels and its history say it. */
export const PROJECT_GONE = 'Monitor project no longer exists; monitor disabled.';
export const OWNER_NOT_IN_TEAM = 'Monitor owner is no longer in the team of this project; monitor disabled.';
export const OWNER_MAY_NOT_CHECK = 'Monitor owner is no longer authorized for this project; monitor disabled.';
/** For a monitor that goes over to a team without a paid plan. Nobody starts to pay for it by that. */
export const STOPPED_WITH_ACCOUNT = 'Monitor owner deleted their account and the team has no paid plan; monitor disabled.';

/** Only the owner sees the page of a monitor, so there it speaks to them. */
const TO_OWNER: Record<string, string> = {
  [PROJECT_GONE]: 'its project no longer exists',
  [OWNER_NOT_IN_TEAM]: 'you are no longer in the team of its project',
  [OWNER_MAY_NOT_CHECK]: 'your role in the team no longer lets you check its project',
  [STOPPED_WITH_ACCOUNT]: 'its former owner deleted their account and the team has no paid plan',
};

/** Why the monitor is off, and what helps. `noMonitoring` says why the plan of its owner checks none: to resume it would not help. */
export function stopNotice(reason: string, noMonitoring?: string): string {
  const why = TO_OWNER[reason];
  const off = why ? `Frontguard turned this monitor off, because ${why}.` : `Frontguard turned this monitor off. ${reason}`;
  if (noMonitoring) return `${off} ${noMonitoring}`;
  if (!why) return off;
  // It is the only stop that leaves the monitor in its project.
  if (reason === STOPPED_WITH_ACCOUNT) return `${off} Resume it to go on. Its checks then count towards your own plan.`;
  return `${off} Resume it to go on without that project.`;
}
