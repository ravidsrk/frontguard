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
  /** Whether the settings of the request are the problem, its address, or the account of the API key, which only its owner can change. */
  about?: 'settings' | 'account' | 'address';
  /** The setting that leads to it, when another one would be accepted although the refusal is about the account. */
  setting?: string;
}

/** For an API from before `reason` in every answer, whose text names the teams. */
const NO_TEAM_SET = 'It is not set which team pays.';

/** Reads the body of a refused request. */
export const readRefusal = async (res: Response): Promise<Refusal> => refusalFrom(await res.json().catch(() => null));

/** The refusal in an answer that was read already, such as that of `POST /v1/run/validate`. */
export function refusalFrom(answer: unknown): Refusal {
  const body = (answer ?? {}) as { error?: unknown; reason?: unknown; teams?: unknown; about?: unknown; setting?: unknown };
  const text = [body.reason, body.error].find((value) => typeof value === 'string') as string | undefined;
  const teams = (Array.isArray(body.teams) ? body.teams : []) as Array<{ id?: unknown } | null>;
  const teamIds = teams.flatMap((team) => (typeof team?.id === 'string' ? [team.id] : []));
  const namesTeams = /\bteamId=/.test(text ?? '');
  return {
    reason: namesTeams ? NO_TEAM_SET : (text ?? '').replace(/\s+/g, ' ').slice(0, 300),
    teamIds,
    about:
      (['settings', 'account', 'address'] as const).find((value) => value === body.about) ??
      (namesTeams || teamIds.length > 0 ? 'account' : undefined),
    ...(typeof body.setting === 'string' ? { setting: body.setting } : {}),
  };
}

/** The refusal for somebody who only uses the app: in a chat, or in the check of a pull request. */
export const refusalForUsers = ({ reason, teamIds }: Refusal): string =>
  teamIds.length > 0 || reason === NO_TEAM_SET ? `${reason} Ask whoever set up Frontguard here to set the Frontguard team that pays.` : reason;

/** What whoever runs the app has to do about it. Empty when it is not about the team. */
export const teamToSet = ({ teamIds }: Refusal): string =>
  teamIds.length > 0
    ? `Set teamId next to the API key of this installation to the Frontguard team that pays: ${teamIds.join(', ')}.`
    : '';
