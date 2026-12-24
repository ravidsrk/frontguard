/** The questions of `frontguard review` at a terminal. */
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { openTerminal, type ReviewShot } from '../../src/cli/review-command.js';

const shot: ReviewShot = { route: '/a', viewport: 400, browser: 'chromium', status: 'regression', current: 'a.png' };
const paths = { baseline: 'b.png', current: 'a.png', diff: 'd.png' };

async function answers(typed: string, questions = 1): Promise<{ choices: string[]; text: string }> {
  const input = new PassThrough();
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 80 });
  let text = '';
  output.on('data', (chunk) => (text += String(chunk)));
  const terminal = openTerminal(input, output);
  input.write(typed);
  const choices: string[] = [];
  for (let i = 1; i <= questions; i++) choices.push(await terminal.ask(shot, paths, `${i} of ${questions}`));
  terminal.close();
  return { choices, text };
}

describe('the question for a shot', () => {
  it.each([
    ['a', 'accept'], ['accept', 'accept'], ['y', 'accept'], [' YES ', 'accept'],
    ['s', 'skip'], ['skip', 'skip'], ['n', 'skip'], ['no', 'skip'],
    ['q', 'quit'], ['quit', 'quit'],
  ])('takes %j for %s', async (word, choice) => {
    expect((await answers(`${word}\n`)).choices).toEqual([choice]);
  });

  it('says which one it is, what to type, and that quitting saves', async () => {
    const { choices, text } = await answers('a\ns\n', 2);
    expect(choices).toEqual(['accept', 'skip']);
    expect(text).toContain('1 of 2: ');
    expect(text).toContain('2 of 2: ');
    expect(text).toContain('accept (a), skip (s), or quit and save (q)?');
  });

  it('asks again for a word that it does not know', async () => {
    const { choices, text } = await answers('acept\n\ny\n');
    expect(choices).toEqual(['accept']);
    expect(text.split('Type a to accept, s to skip, or q to quit and save: ').length).toBeGreaterThan(2);
  });

  it.each([['Ctrl+C', '\u0003'], ['Ctrl+D', '\u0004']])('stops at %s', async (_, key) => {
    expect((await answers(`a\n${key}`, 2)).choices).toEqual(['accept', 'stop']);
  });
});
