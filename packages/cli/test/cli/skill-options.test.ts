/** R-1066: baselines saved with other options than the check has make pages show as changed, and save private text. */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

const skill = resolve(import.meta.dirname, '../../../../skills/frontguard');

it('saves and compares with the same options in the skill for agents', () => {
  const files = readdirSync(skill, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.md'));
  const commands = files.flatMap((file) =>
    [...readFileSync(join(skill, file), 'utf8').matchAll(/frontguard (?:run|update-baselines) -[^`\n]*/g)].map(([command]) => command));
  expect(commands.length).toBeGreaterThan(6);
  expect(commands.filter((command) => !command.includes('--wait-for-stability --redact-sensitive'))).toEqual([]);
});
