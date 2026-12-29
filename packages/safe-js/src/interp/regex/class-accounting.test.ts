import {expect, it} from 'vitest';
import {Budget} from '../budget.js';
import {createRegexMatchProgress, matchRegex} from './engine.js';
import {parseRegex} from './parse.js';

it.each(['[abcdefghij]', '[^abcdefghij]', '[a-cd-fg-i]', '[\\d\\w\\s]'])
  ('charges each class item in %s with and without Unicode mode', source => {
    const ordinary = new Budget(), unicode = new Budget();
    matchRegex(parseRegex(source), '!', 0, ordinary);
    matchRegex(parseRegex(source, 'u'), '!', 0, unicode);
    expect(ordinary.stepsUsed).toBe(unicode.stepsUsed);
  });

it('parks before the next class item when its step budget expires', () => {
  const progress = createRegexMatchProgress();
  expect(() => matchRegex(parseRegex('[abcdefghij]'), '!', 0, new Budget({maxSteps: 3}), progress))
    .toThrow(expect.objectContaining({budget: 'steps'}));
  expect(progress.attempt).toBe(0);
  expect(progress.active[0].index).toBe(1);
  const remaining = new Budget();
  expect(matchRegex(parseRegex('[abcdefghij]'), '!', 0, remaining, progress)).toBeNull();
  expect(remaining.stepsUsed).toBe(11);
});

it('retains a non-Unicode class cursor through public JSON checkpoints', async () => {
  const {dump, run} = await import('../../index.js');
  const source = 'let calls=0;const r=/[abcdefghij]/g,input={toString(){calls++;return "j"}};await 0;return [r.test(input),r.lastIndex,calls]';
  const initial = run(source);
  let snapshot = JSON.parse(await dump(initial)), result;
  const expected = {ok: true, returnValue: [true, 1, 1]};
  expect(await initial).toMatchObject(expected);
  for (let slice = 0; slice < 80; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 2})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({budget: 'steps'});}
    snapshot = JSON.parse(await dump(task, {onFailure: 'checkpoint'}));
  }
  expect(result).toMatchObject(expected);
});
