import {afterEach, expect, it, vi} from 'vitest';
import {Budget, dump, run, type RunSnapshot} from './index.js';
import * as format from './snapshot/dump-format.js';

afterEach(() => vi.restoreAllMocks());

it('serializes a restored budget checkpoint once before exposing it', async () => {
  const source = 'await 0; return 42;';
  const initial = run(source);
  const snapshot: RunSnapshot = JSON.parse(await dump(initial));
  expect(await initial).toMatchObject({ok: true, returnValue: 42});

  const serialize = vi.spyOn(format, 'serializeSafeJSSnapshot');
  const limited = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
  await expect(limited).rejects.toMatchObject({budget: 'steps'});
  expect(serialize).toHaveBeenCalledTimes(1);

  const checkpoint: RunSnapshot = JSON.parse(await dump(limited, {onFailure: 'checkpoint'}));
  expect(checkpoint.execution).toBeDefined();
  expect(await run(source, {snapshot: checkpoint})).toMatchObject({ok: true, returnValue: 42});
});
