import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "toReversed length and descending reads", source: `return Array.prototype.toReversed.call({get length(){mark(1);return {valueOf(){mark(2);return 2}}},get 1(){mark(3);return 2},get 0(){mark(4);return 1}})`, expected: [2,1], steps: 4},
  {name: "with length, index and source reads", source: `return Array.prototype.with.call({get length(){mark(1);return {valueOf(){mark(2);return 2}}},get 0(){mark(4);return 1},get 1(){throw 'replaced'}},{valueOf(){mark(3);return 1}},9)`, expected: [1,9], steps: 4},
  {name: "toSpliced length, bounds and source reads", source: `return Array.prototype.toSpliced.call({get length(){mark(1);return {valueOf(){mark(2);return 3}}},get 0(){mark(5);return 1},get 1(){throw 'deleted'},get 2(){mark(6);return 3}},{valueOf(){mark(3);return 1}},{valueOf(){mark(4);return 1}},9)`, expected: [1,9,3], steps: 6},
  ...["toReversed", "with", "toSpliced"].map(method => ({name: method+" proxy element reads", source: `const a=new Proxy([1,2,3],{has(){throw 'unexpected has'},get(t,k,r){if(k==='0')mark(${method === "toReversed" ? 3 : 1});if(k==='1')mark(2);if(k==='2')mark(${method === "toReversed" ? 1 : method === "with" ? 2 : 3});return Reflect.get(t,k,r)}});return a.${method}(${method === "with" ? '1,9' : ''})`, expected: method === "toReversed" ? [3,2,1] : method === "with" ? [1,9,3] : [1,2,3], steps: method === "with" ? 2 : 3})),
  {name: "with invalid index", source: `try{return [3].with({valueOf(){mark(1);return Infinity}},9)}catch(e){return e instanceof RangeError}`, expected: true, steps: 1},
  {name: "toSpliced changed bounds conversion hook", source: `const start={get valueOf(){Object.defineProperty(this,'valueOf',{value:()=>{throw 'reread'}});mark(1);return function(){mark(2);return 1}}};return [1,2,3].toSpliced(start,1,9)`, expected: [1,9,3], steps: 2},
  {name: "nested copying", source: `return Array.prototype.toReversed.call({length:1,get 0(){const r=Array.prototype.with.call({length:2,get 0(){mark(1);return 3}},1,9);mark(2);return r}})`, expected: [[3,9]], steps: 2},
  {name: "with captured length after shrink", source: `const a=[1,2,3];return a.with({valueOf(){a.length=0;mark(1);return -1}},9)`, expected: [undefined,undefined,9], steps: 1},
  {name: "toSpliced captured length after growth", source: `const a=[1,2,3];return a.toSpliced({valueOf(){a.push(4);mark(1);return 1}},{valueOf(){mark(2);return 1}},9)`, expected: [1,9,3], steps: 2},
  {name: "with empty array still converts index", source: `const thrown={};try{[].with({valueOf(){mark(1);throw thrown}},9)}catch(e){return e===thrown}`, expected: true, steps: 1},
  {name: "toSpliced empty array conversions", source: `return [].toSpliced({valueOf(){mark(1);return 0}},{valueOf(){mark(2);return Infinity}},9)`, expected: [9], steps: 2},
  {name: "bound with on a string", source: `return Array.prototype.with.bind('abc')({valueOf(){mark(1);return -1}},9)`, expected: ["a","b",9], steps: 1},
  {name: "inherited getter and dense holes", source: `const a=Object.create({get 1(){mark(1);return 3}});a.length=3;const r=Array.prototype.toReversed.call(a);return [Object.keys(r),r]`, expected: [["0","1","2"],[undefined,3,undefined]], steps: 1},
  {name: "generator called by getter", source: `function* gen(){mark(1);yield 3;mark(2);yield 4}const g=gen();return Array.prototype.toReversed.call({length:2,get 1(){return g.next().value},get 0(){return g.next().value}})`, expected: [3,4], steps: 2},
  {name: "species ignored and shallow identity preserved", source: `const value={};const a=[value,value,3];Object.defineProperty(a,'constructor',{get(){throw 'species'}});Object.defineProperty(a,2,{get(){mark(1);return 3}});const r=a.toSpliced();return [r[0]===value,r[0]===r[1],r[2]]`, expected: [true,true,3], steps: 1},
])("retains array copying progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated array copy prefix");
      if (index === step) entered.resolve();
    }, "re-issue")}});
    await Promise.race([entered.promise, execution.then(result => {
      throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`);
    })]);
    try {
      await execution.pause();
      snapshot = JSON.parse(await dump(execution).catch(error => {
        throw new Error(`Cannot checkpoint ${name} at step ${step}`, {cause: error});
      }));
    } finally {
      execution.resume();
      expect(await execution).toMatchObject({ok: true, returnValue: expected});
    }
    expect(await run(source, {snapshot, bindings: {mark: (index: number) => {
      if (index <= step) throw new Error("Repeated array copy prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it.each(["toReversed", "with", "toSpliced"])("retains a partial %s copy after the source releases its element", async method => {
  const source = `let value={payload:'a'.repeat(8000)};return Array.prototype.${method}.call({length:3,get ${method === "toReversed" ? 2 : 0}(){const result=value;value=null;return result},get 1(){mark();return 2},${method === "toReversed" ? '0:3' : '2:3'}}${method === "with" ? ',2,9' : method === "toSpliced" ? ',2,1,9' : ''})`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  const expected = [{payload: "a".repeat(8000)},2,method === "toReversed" ? 3 : 9];
  try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: expected});}
  const bindings = {mark: () => {throw new Error("Repeated array copying getter");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: expected});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
