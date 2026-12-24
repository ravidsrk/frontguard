/**
 * Why the Cloud API refused a request, for the apps that ask for runs. Their users did not write
 * the request, so they cannot follow a hint such as "add ?teamId=…". Package export `./refusal`.
 *
 * @module refusal
 */

export interface Refusal {
  /** The reason on one line. Empty when the answer has none, such as the page of a proxy. */
  reason: string;
  /** The ids of the teams that could pay, when it was not set which one does. */
  teamIds: string[];
}

/** Reads the body of a refused request. */
export async function readRefusal(res: Response): Promise<Refusal> {
  const body = ((await res.json().catch(() => null)) ?? {}) as { error?: unknown; reason?: unknown; teams?: unknown };
  const text = [body.reason, body.error].find((value) => typeof value === 'string') as string | undefined;
  const teams = (Array.isArray(body.teams) ? body.teams : []) as Array<{ id?: unknown } | null>;
  return {
    reason: (text ?? '').replace(/\s+/g, ' ').slice(0, 300),
    teamIds: teams.flatMap((team) => (typeof team?.id === 'string' ? [team.id] : [])),
  };
}

/** The refusal for somebody who only uses the app: in a chat, or in the check of a pull request. */
export const refusalForUsers = ({ reason, teamIds }: Refusal): string =>
  teamIds.length > 0 ? `${reason} Ask whoever set up Frontguard here to set the Frontguard team that pays.` : reason;

/** What whoever runs the app has to do about it. Empty when it is not about the team. */
export const teamToSet = ({ teamIds }: Refusal): string =>
  teamIds.length > 0
    ? `Set teamId next to the API key of this installation to the Frontguard team that pays: ${teamIds.join(', ')}.`
    : '';
