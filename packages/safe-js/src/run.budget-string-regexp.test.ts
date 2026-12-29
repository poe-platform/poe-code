import {expect, it} from 'vitest';
import {Budget, dump, run, type RunSnapshot} from './index.js';

it.each([
  ['match', 'return "aa".match(r)', ['a', 'a']],
  ['search', 'return "a".search(r)', 0],
  ['split', 'return "xax".split(r)', ['x', 'a', 'x']],
  ['replace', 'return "aa".replace(r,"x")', 'xx'],
  ['replace captures', 'return "a".replace(r,"$1")', 'a'],
  ['replaceAll', 'return "aa".replaceAll(r,"x")', 'xx'],
  ['matchAll', 'return Array.from("aa".matchAll(r),m=>m[0])', ['a', 'a']],
])('preserves execution during String.%s matcher checkpoints', async (_name, body, expected) => {
  const source = _name === 'split'
    ? `const r=/(a)/y;r.constructor={[Symbol.species]:function(){return r}};await 0;${body}`
    : `const r=${_name === 'replace captures' ? '/(?<x>a)/g' : '/a/g'};await 0;${body}`;
  const initial = run(source, {budget: new Budget({maxSteps: 10000})});
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  const outcome = {ok: true, returnValue: expected};
  const checkpoints = new Set<string>();
  expect(await initial).toMatchObject(outcome);
  for (let slice = 0; slice < 150; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: _name === 'split' || _name === 'replace captures' ? 1 : 2})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({budget: 'steps'});}
    const saved = await dump(task, {onFailure: 'checkpoint'});
    expect(checkpoints.has(saved), 'checkpoint must advance').toBe(false);
    checkpoints.add(saved);
    snapshot = JSON.parse(saved);
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(outcome);
});


it.each([
  ['unicode empty matches', 'const r=/(?:)/gu;', 'return ["😀".match(r),r.lastIndex]', [['', ''], 0]],
  ['replacement coercion', 'let n=0;const r=/(?<x>a)/g;const text={toString(){n++;return "$<x>:$&"}};',
    'return ["aa".replace(r,text),n,r.lastIndex]', ['a:aa:a', 1, 0]],
  ['replacement callbacks', 'let calls=[];const r=/a/g;',
    'const text="aa".replace(r,(s,i)=>{calls.push(i);return {toString(){calls.push("str");return "x"}}});return [text,calls]', ['xx', [0, 'str', 1, 'str']]],
  ['custom exec', 'let calls=[];const r=/a/g;r.exec=function(s){calls.push(this.lastIndex);return RegExp.prototype.exec.call(this,s)};',
    'return ["aa".match(r),calls]', [['a','a'], [0,1,2]]],
  ['sticky lastIndex coercion', 'let n=0;const r=/a/y;r.lastIndex={valueOf(){n++;return 1}};',
    'return ["ba".replace(r,"$&:$&"),n,r.lastIndex]', ['ba:a', 1, 2]],
  ['iterator advancement', 'const r=/(?:)/gu;',
    'return Array.from("😀".matchAll(r),m=>m.index)', [0,2]],
])('preserves %s across checkpoints', async (_name, setup, body, expected) => {
  const source = `${setup}await 0;${body}`;
  const initial = run(source, {budget: new Budget({maxSteps: 10000})});
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject({ok: true, returnValue: expected});
  let failures = 0;
  for (let slice = 0; slice < 100; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 10})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({budget: 'steps'}); failures++;}
    snapshot = JSON.parse(await dump(task, {onFailure: 'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(failures).toBeGreaterThan(0);
  expect(result).toMatchObject({ok: true, returnValue: expected});
});
