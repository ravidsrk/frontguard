/**
 * Gate for every command that saves baselines. A person has to say that they looked first: judge mode,
 * a caption of a model or `confirm_reviewed: true` in the MCP server do not say that.
 */

import { CLI_COMMAND } from '../utils/text.js';

export interface BaselineWriteIntent {
  writing: boolean;
  confirmBaselines: boolean;
  judgeMode: boolean;
  /** What the person typed, to name the command that saves. */
  command: 'review' | 'update-baselines' | 'run --update-baselines';
}

const LOOK_AT = {
  review: 'Look at the changes in the report first',
  'update-baselines': 'Look at the pages of your app first, because it saves them as they are now',
  'run --update-baselines': 'Look at the pages of your app first, because it saves them as they are now',
};

export function baselineWriteBlockReason({ writing, confirmBaselines, judgeMode, command }: BaselineWriteIntent): string | null {
  if (!writing || (confirmBaselines && !judgeMode)) return null;
  return [
    judgeMode
      ? `Nothing was saved, because --mode judge cannot confirm a save. ${LOOK_AT[command]}, then type this without --mode judge:`
      : `Nothing was saved, because this ran without --confirm-baselines. ${LOOK_AT[command]}, then type this, with your other options:`,
    `    ${CLI_COMMAND} ${command} --confirm-baselines`,
    'An agent must leave this step to a person.',
  ].join('\n');
}
