import {expect, it, vi} from 'vitest';
import {Budget, dump, run, type RunSnapshot} from '../../index.js';

it('charges live backtracking and capture state before exceeding the data budget', async () => {
  const source = 'const r=/((a){20})+/;return r.test("a".repeat(800))';
  await expect(run(source, {budget: new Budget({maxSteps: 100000, dataSize: 5000})}))
    .rejects.toMatchObject({budget: 'dataSize'});
});

it('enforces the same data limit after restoring before a match', async () => {
  const source = 'const r=/((a){20})+/,input="a".repeat(800);await 0;return r.test(input)';
  const initial = run(source, {budget: new Budget({maxSteps: 100000})});
  const snapshot = JSON.parse(await dump(initial));
  expect(await initial).toMatchObject({ok: true, returnValue: true});
  await expect(run(source, {snapshot, budget: new Budget({maxSteps: 100000, dataSize: 5000})}))
    .rejects.toMatchObject({budget: 'dataSize'});
});

it('releases completed backtracking state between repeated matches', async () => {
  const source = 'const r=/((a){2})+/;let matched=0;for(let i=0;i<40;i++)if(r.test("aaaa"))matched++;return matched';
  expect(await run(source, {budget: new Budget({maxSteps: 10000, dataSize: 5000})}))
    .toMatchObject({ok: true, returnValue: 40});
});

it('resumes a data-limited match when given a larger data budget', async () => {
  const source = 'effect();let calls=0;const r=/((a){20})+/;const input={toString(){calls++;return "a".repeat(800)}};return [r.test(input),calls]';
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  for (let failure = 0; failure < 2; failure++) {
    const limited = run(source, {snapshot, bindings:{effect}, budget: new Budget({maxSteps: 100000, dataSize: 5000})});
    await expect(limited).rejects.toMatchObject({budget: 'dataSize'});
    snapshot = JSON.parse(await dump(limited, {onFailure: 'checkpoint'}));
    expect(snapshot!.execution).toBeDefined();
    expect(effect).toHaveBeenCalledOnce();
  }
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot, bindings:{effect}, budget: new Budget({maxSteps: 100000, dataSize: 1000000})}))
      .toMatchObject({ok: true, returnValue: [true, 1]});
  expect(effect).toHaveBeenCalledOnce();
});

it.each(['a', 'b'])('does not repeat a completed /%s/ attempt after its data charge suspends', async source => {
  const {vi} = await import('vitest');
  const {parseRegex} = await import('./parse.js');
  const {createRegexMatchProgress, matchRegex} = await import('./engine.js');
  const {SandboxError} = await import('../budget.js');
  const pattern = parseRegex(source), progress = createRegexMatchProgress();
  const {measureSandboxData} = await import('../values.js');
  const limit = measureSandboxData(['a', {...progress, phase: 'match', pattern}]) + 1;
  const budget = new Budget({dataSize: limit});
  const reconcile = budget.reconcileCompileData.bind(budget);
  const charge = vi.spyOn(budget, 'reconcileCompileData').mockImplementation((...args) => {
    if (progress.outcome !== undefined && progress.active.length === 0)
      throw new SandboxError({budget: 'dataSize', current: limit + 1, limit});
    return reconcile(...args);
  });
  expect(() => matchRegex(pattern, 'a', 0, budget, progress)).toThrow(SandboxError);
  charge.mockRestore();
  expect(progress.active).toHaveLength(0);
  expect(progress.outcome?.done).toBe(source === 'b');
  const resumed = new Budget({dataSize: 100000});
  const match = matchRegex(pattern, 'a', 0, resumed, progress);
  if (source === 'a') expect(match).toMatchObject({text: 'a'});
  else expect(match).toBeNull();
  expect(resumed.stepsUsed).toBe(source === 'a' ? 0 : 2);
});

it('bounds full accounting walks while matching with a generous data budget', async () => {
  const {vi} = await import('vitest');
  const values = await import('../values.js');
  const {parseRegex} = await import('./parse.js');
  const {matchRegex} = await import('./engine.js');
  const reconcile = vi.spyOn(values, 'reconcileCompiledValues');
  try {
    expect(matchRegex(parseRegex('((a){20})+'), 'a'.repeat(800), 0,
      new Budget({maxSteps: 100000, dataSize: 1000000}))).toMatchObject({text: 'a'.repeat(800)});
    expect(reconcile.mock.calls.length).toBeLessThan(20);
  } finally {reconcile.mockRestore();}
});

it('does not leave estimated scratch growth charged after a direct match', async () => {
  const {parseRegex} = await import('./parse.js');
  const {matchRegex} = await import('./engine.js');
  const {measureSandboxData} = await import('../values.js');
  const budget = new Budget({maxSteps: 100000, dataSize: 35000});
  const result = matchRegex(parseRegex('((a){2})+'), 'a'.repeat(20), 0, budget);
  expect(budget.currentDataSize).toBe(measureSandboxData([result]));
  expect(() => budget.chargeDataUsage(100)).not.toThrow();
});

it('does not retain provisional growth while reconciliation is deferred', async () => {
  const {createRealm} = await import('../../index.js');
  let callback: unknown;
  const budget = new Budget({maxSteps: 100000, dataSize: 15000});
  const realm = createRealm({budget, callbackScheduling: 'after-prefix', bindings: {save(value: unknown) {callback = value;}}});
  try {
    expect(await realm.evaluate('save(() => {const r=/((a){2})+/;for(let i=0;i<5;i++)r.test("aaaa");return "a".repeat(3000).replace("a","b").length})'))
      .toMatchObject({ok: true});
    expect(await realm.startCallback(callback).result).toBe(3000);
  } finally {await realm.close();}
});

it('bounds exact walks when matching under deferred reconciliation', async () => {
  const {vi} = await import('vitest');
  const {parseRegex} = await import('./parse.js');
  const {matchRegex} = await import('./engine.js');
  const budget = new Budget({maxSteps: 100000, dataSize: 100000}), release = budget.deferReconciliation();
  const reconcile = vi.spyOn(budget, 'reconcileCompileData');
  try {
    expect(matchRegex(parseRegex('((a){2})+'), 'a'.repeat(100), 0, budget)).toMatchObject({text: 'a'.repeat(100)});
    expect(reconcile.mock.calls.length).toBeLessThan(20);
  } finally {reconcile.mockRestore(); release();}
});
