import {expect,it} from 'vitest';
import {Budget,dump,run} from '../../index.js';

const bounds=['9007199254740992','9007199254740993','9'.repeat(310)];
it.each(bounds)('accepts exact mathematical repetition bound %s',async bound=>{
 const source=`const exact=new RegExp('a{${bound}}','u'),range=new RegExp('a{0,${bound}}','u');return [exact.source,exact.test('aaa'),range.exec('aaa')[0]]`;
 expect(await run(source,{budget:new Budget({maxSteps:5000})})).toMatchObject({ok:true,returnValue:[`a{${bound}}`,false,'aaa']});
});

it.each([
 ['9007199254740992','9007199254740993',true],
 ['9007199254740993','9007199254740992',false],
 ['1'+'0'.repeat(310),'9'.repeat(310),false],
 ['9'.repeat(310),'1'+'0'.repeat(310),true],
])('compares the exact bounds {%s,%s}',async(min,max,valid)=>{
 const source=`try{new RegExp('a{${min},${max}}','u');return true}catch(e){if(e instanceof SyntaxError)return false;throw e}`;
 expect(await run(source,{budget:new Budget({maxSteps:10000})})).toMatchObject({ok:true,returnValue:valid});
});

it('preserves large compiled bounds across JSON restoration',async()=>{
 const source=`const re=new RegExp('a{0,9007199254740993}','u');await 0;return re.exec('aa')[0]`;
 const task=run(source,{budget:new Budget({maxSteps:5000})}),snapshot=JSON.parse(await dump(task));
 expect(await task).toMatchObject({ok:true,returnValue:'aa'});
 expect(await run(source,{snapshot,budget:new Budget({maxSteps:5000})})).toMatchObject({ok:true,returnValue:'aa'});
});

it.each([
  ['a{0,9007199254740993}?', 'aaa', ''],
  ['a{9007199254740993,}', 'aaa', null],
  ['a{0000000000000000000000000000000000000002}', 'aaa', 'aa'],
  ['a{0009007199254740993}', 'aaa', null],
  ['a{0,9007199254740993}', '', ''],
])('matches literal /%s/ with exact bounds', async (pattern, input, match) => {
  expect(await run(`const match=/${pattern}/u.exec(${JSON.stringify(input)});return match===null?null:match[0]`, {
    budget: new Budget({maxSteps: 5000})
  })).toMatchObject({ok: true, returnValue: match});
});

it.each(['constructor', 'compile'])('restores large bounds while parsing with %s', async operation => {
  const pattern = 'a{9007199254740993,9007199254740994}?';
  const source = `const re=/old/;await 0;const result=${operation === 'constructor' ? `new RegExp('${pattern}','u')` : `re.compile('${pattern}','u')`};return result.source`;
  const initial = run(source);
  let snapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject({ok: true, returnValue: pattern});
  for (let slice = 0; slice < 150; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 11})});
    try { result = await task; break; }
    catch (error) { expect(error).toMatchObject({budget: 'steps'}); }
    snapshot = JSON.parse(await dump(task, {onFailure: 'checkpoint'}));
  }
  expect(result).toMatchObject({ok: true, returnValue: pattern});
});

it('increments a restored repetition count beyond safe integers exactly', async () => {
  const {parseRegex} = await import('./parse.js');
  const {createRegexMatchProgress, matchRegex} = await import('./engine.js');
  const pattern = parseRegex('(?:){9007199254740993}'), progress = createRegexMatchProgress();
  expect(() => matchRegex(pattern, '', 0, new Budget({maxSteps: 2}), progress)).toThrow();
  const repetition = progress.active[0].pending![0];
  (repetition as {count: number | bigint}).count = 9007199254740992n;
  expect(matchRegex(pattern, '', 0, new Budget({maxSteps: 20}), progress)).toMatchObject({text: ''});
});

it('preserves large repetition counters across matching checkpoints', async () => {
  const source = 'const r=/a{0,9007199254740993}/u;await 0;return r.exec("aa")[0]';
  const initial = run(source);
  let snapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject({ok: true, returnValue: 'aa'});
  for (let slice = 0; slice < 50; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 2})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({budget: 'steps'});}
    snapshot = JSON.parse(await dump(task, {onFailure: 'checkpoint'}));
  }
  expect(result).toMatchObject({ok: true, returnValue: 'aa'});
});

it('rejects additional fields on a saved parser BigInt', async () => {
  const {restore} = await import('../../restore.js');
  const {SnapshotValidationError} = await import('../../snapshot/validation.js');
  const source = 'await 0;return new RegExp("a{9007199254740993,9007199254740994}").source';
  const initial = run(source);
  let snapshot = JSON.parse(await dump(initial));
  await initial;
  for (let slice = 0; slice < 100; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 11})});
    await expect(task).rejects.toMatchObject({budget: 'steps'});
    snapshot = JSON.parse(await dump(task, {onFailure: 'checkpoint'}));
    const heap = snapshot.heap as Record<string, any>;
    const frame = Object.values(heap).find(node => node.kind === 'object' && node.entries?.kind === 'quantifier' && node.entries.min?.kind === 'bigint');
    if (frame === undefined) continue;
    frame.entries.min.extra = 1;
    expect(() => restore(snapshot, {source})).toThrow(SnapshotValidationError);
    return;
  }
  throw new Error('Missing BigInt parser continuation');
});

it.each(['a{9007199254740993}', 'a*'])('promotes a restored safe-number counter exactly in %s', async source => {
  const {parseRegex} = await import('./parse.js');
  const {createRegexMatchProgress, matchRegex} = await import('./engine.js');
  const pattern = parseRegex(source), progress = createRegexMatchProgress();
  expect(() => matchRegex(pattern, 'aa', 0, new Budget({maxSteps: 2}), progress)).toThrow();
  progress.active[0].pending![0].count = Number.MAX_SAFE_INTEGER;
  expect(() => matchRegex(pattern, 'aa', 0, new Budget({maxSteps: 2}), progress)).toThrow();
  expect(progress.active[0].pending!.at(-1)!.count).toBe(9007199254740992n);
  expect(matchRegex(pattern, 'aa', 0, new Budget({maxSteps: 20}), progress)).toMatchObject({text: 'aa'});
});
