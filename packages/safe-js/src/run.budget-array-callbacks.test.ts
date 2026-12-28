import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "map", source: "const a=[1,2,3];return a.map(x => { effect(); return x*2; });", expected: [2,4,6], steps: 12},
  {name: "map after a callback", source: "const a=[1,2,3];return a.map(x => { effect(); return x*2; });", expected: [2,4,6], steps: 22},
  {name: "reduce", source: "return [1,2,3].reduce((a,b) => { effect(); return a+b; },0);", expected: 6, steps: 10},
  {name: "reduce after a callback", source: "return [1,2,3].reduce((a,b) => { effect(); return a+b; },0);", expected: 6, steps: 19},
  ...[
    {name: "filter", expression: "a.filter(x => {effect(); return x > 1;})", expected: [2,3]},
    {name: "find", expression: "a.find(x => {effect(); return x === 3;})", expected: 3},
    {name: "findIndex", expression: "a.findIndex(x => {effect(); return x === 3;})", expected: 2},
    {name: "findLast", expression: "a.findLast(x => {effect(); return x === 1;})", expected: 1},
    {name: "findLastIndex", expression: "a.findLastIndex(x => {effect(); return x === 1;})", expected: 0},
    {name: "some", expression: "a.some(x => {effect(); return x === 3;})", expected: true},
    {name: "every", expression: "a.every(x => {effect(); return x < 3;})", expected: false},
    {name: "forEach", expression: "a.forEach(x => {effect();})", expected: undefined},
    {name: "reduceRight", expression: "a.reduceRight((sum,x) => {effect(); return sum+x;},0)", expected: 6},
    {name: "flatMap", expression: "a.flatMap(x => {effect(); return [x,x];})", expected: [1,1,2,2,3,3]},
    {name: "borrowed map", expression: "Array.prototype.map.call(a,x => {effect(); return x*2;})", expected: [2,4,6]}
  ].map(({name, expression, expected}) => ({name, source: `const a=[1,2,3];return ${expression};`, expected, steps: name === "reduceRight" ? 13 : 12}))
])("resumes $name at native budget boundaries", async ({source, expected, steps}) => {
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  let result;
  for (let slice = 0; slice < 30; slice++) {
    const execution = run(source, {snapshot, bindings: {effect}, budget: new Budget({maxSteps: steps})});
    try { result = await execution; break; }
    catch (error) { expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"}); }
    snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: expected});
  expect(effect).toHaveBeenCalledTimes(3);
});
