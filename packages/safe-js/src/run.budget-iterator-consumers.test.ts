import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "toArray", expression: "it.toArray()", expected: [1, 2]},
  {name: "reduce", expression: "it.reduce((a, v) => {log.push(v); return a + v}, 0)", expected: 3, log: [1, 2]},
  {name: "forEach", expression: "it.forEach(v => log.push(v))", expected: undefined, log: [1, 2]},
  {name: "some", expression: "it.some(v => {log.push(v); return v === 2})", expected: true, log: [1, 2]},
  {name: "every", expression: "it.every(v => {log.push(v); return v < 2})", expected: false, log: [1, 2]},
  {name: "find", expression: "it.find(v => {log.push(v); return v === 2})", expected: 2, log: [1, 2]},
  {name: "includes", expression: "it.includes(2)", expected: true},
  {name: "join", expression: "it.join('-')", expected: "1-2"}
])("retains iterator $name progress across one-step checkpoints", async ({expression, expected, log = []}) => {
  const source = `const log = []; const it = [1, 2].values(); return [${expression}, log];`;
  const outcome = {ok: true, returnValue: [expected, log]};
  expect(await run(source)).toMatchObject(outcome);
  let snapshot: RunSnapshot | undefined, result;
  for (let slice = 0; slice < 180; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"});}
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject(outcome);
});

it.each([
  {name: "inherited protocol getters", body: `let i = 0; const proto = {
    get next() {log.push('next'); return () => Object.create({
      get done() {log.push('done'); return i === 2},
      get value() {log.push('value'); return ++i}
    })}, get return() {log.push('return'); return () => {log.push('close'); return {}}}
  }; const it = Object.create(proto); const value = Iterator.prototype.some.call(it, x => x === 2);
  return [value, log];`, expected: [true, ['next', 'done', 'value', 'done', 'value', 'return', 'close']]},
  {name: "callback throw and closing throw", body: `const reason = {}; const it = {
    next() {log.push('next'); return {value: 1}},
    return() {log.push('close'); throw 7}
  }; try {Iterator.prototype.forEach.call(it, () => {log.push('callback'); throw reason})}
  catch (e) {return [e === reason, log]}`, expected: [true, ['next', 'callback', 'close']]},
  {name: "invalid callback cleanup", body: `const it = {return() {log.push('close'); return {}}};
    try {Iterator.prototype.some.call(it, null)} catch (e) {return [e instanceof TypeError, log]}`,
    expected: [true, ['close']]},
  {name: "reduce without initial value", body: `return [[1,2,3].values().reduce((a,v,i) => {
    log.push(i); return a + v}), log]`, expected: [6, [1, 2]]},
  {name: "join conversion fallback", body: `const value = {toString() {log.push('string'); return {}},
    valueOf() {log.push('value'); return 7}}; return [[value].values().join(value), log]`,
    expected: ['7', ['string', 'value', 'string', 'value']]},
  {name: "join conversion throw", body: `const it = {next() {return {value: {toString() {
    log.push('string'); throw 7}}}}, return() {log.push('close'); return {}}};
    try {Iterator.prototype.join.call(it)} catch (e) {return [e, log]}`, expected: [7, ['string', 'close']]}
])("retains $name through repeated consumer restores", async ({body, expected}) => {
  const source = `const log = []; ${body}`;
  const outcome = {ok: true, returnValue: expected};
  expect(await run(source)).toMatchObject(outcome);
  let snapshot: RunSnapshot | undefined, result;
  for (let slice = 0; slice < 150; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 3})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"});}
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject(outcome);
});
