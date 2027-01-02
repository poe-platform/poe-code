import {afterEach, expect, it, vi} from 'vitest';
import {Budget, dump, run, type RunSnapshot} from './index.js';
import * as format from './snapshot/dump-format.js';

afterEach(() => vi.restoreAllMocks());

it.each([false, true])('serializes a restored budget checkpoint once before exposing it (module: %s)', async module => {
  const source = module ? 'await 0; export const value = 42;' : 'await 0; return 42;';
  const options = module ? {sourceType: 'module' as const} : {};
  const expected = {ok: true, returnValue: module ? {value: 42} : 42};
  const initial = run(source, options);
  const snapshot: RunSnapshot = JSON.parse(await dump(initial));
  expect(await initial).toMatchObject(expected);

  const serialize = vi.spyOn(format, 'serializeSafeJSSnapshot');
  const limited = run(source, {...options, snapshot, budget: new Budget({maxSteps: 1})});
  await expect(limited).rejects.toMatchObject({budget: 'steps'});
  expect(serialize).toHaveBeenCalledTimes(1);

  const checkpoint: RunSnapshot = JSON.parse(await dump(limited, {onFailure: 'checkpoint'}));
  expect(module ? checkpoint.moduleGraph : checkpoint.execution).toBeDefined();
  expect(await run(source, {...options, snapshot: checkpoint})).toMatchObject(expected);
});
