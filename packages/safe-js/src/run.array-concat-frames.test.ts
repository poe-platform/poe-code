import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "spreadability, length conversion and element", source: `return Array.prototype.concat.call({get [Symbol.isConcatSpreadable](){mark(1);return true},get length(){mark(2);return {valueOf(){mark(3);return 1}}},get 0(){mark(4);return 3}})`, expected: [3], steps: 4},
  {name: "species and result property operations", source: `const a=[3];const factory={get [Symbol.species](){mark(2);return function(){mark(3);return new Proxy({},{defineProperty(t,k,d){mark(4);return Reflect.defineProperty(t,k,d)},set(t,k,v){mark(5);t[k]=v;return true}})}}};Object.defineProperty(a,'constructor',{get(){mark(1);return factory}});const r=a.concat();return [r.length,r[0]]`, expected: [1,3], steps: 5},
  {name: "source has and get traps", source: `const a=new Proxy([3],{has(t,k){mark(1);return Reflect.has(t,k)},get(t,k,r){if(k==='0')mark(2);return Reflect.get(t,k,r)}});return a.concat()`, expected: [3], steps: 2},
  {name: "successive sources and entries", source: `const a=[1,2];Object.defineProperty(a,0,{get(){mark(1);return 1}});Object.defineProperty(a,1,{get(){mark(2);return 2}});return a.concat({get [Symbol.isConcatSpreadable](){mark(3);return true},get length(){mark(4);return 1},get 0(){mark(5);return 3}})`, expected: [1,2,3], steps: 5},
  {name: "unspread object identity", source: `const entry={get [Symbol.isConcatSpreadable](){mark(1);return false},get length(){throw 'unused'}};const r=[].concat(entry);return [r.length,r[0]===entry]`, expected: [1,true], steps: 1},
  {name: "nested concat", source: `return [].concat({[Symbol.isConcatSpreadable]:true,length:1,get 0(){const r=[].concat({[Symbol.isConcatSpreadable]:true,length:1,get 0(){mark(1);return 3}});mark(2);return r}})`, expected: [[3]], steps: 2},
  {name: "class species", source: `const a=[3];a.constructor={[Symbol.species]:class {constructor(n){mark(1);this.length=n}}};const r=a.concat(4);return [r.length,r[0],r[1]]`, expected: [2,3,4], steps: 1},
  {name: "throwing getter identity", source: `const thrown={};try{[].concat({[Symbol.isConcatSpreadable]:true,length:1,get 0(){mark(1);throw thrown}})}catch(e){return e===thrown}`, expected: true, steps: 1},
  {name: "sparse and inherited elements", source: `const a=Object.create({get 1(){mark(1);return 3}});a.length=3;a[Symbol.isConcatSpreadable]=true;const r=[].concat(a);return [r.length,Object.keys(r),r[1]]`, expected: [3,["1"],3], steps: 1},
  {name: "species aliases source", source: `const a=[1,2];a.constructor={[Symbol.species]:function(){mark(1);return a}};Object.defineProperty(a,0,{get(){mark(2);return 1},configurable:true});Object.defineProperty(a,1,{get(){mark(3);return 2},configurable:true});const r=a.concat([3]);return [r===a,r.length,r[0],r[1],r[2]]`, expected: [true,3,1,2,3], steps: 3},
  {name: "spreadability changes between repeated sources", source: `let calls=0;const a={get [Symbol.isConcatSpreadable](){mark(++calls);return calls===2},length:1,0:3};const r=[].concat(a,a);return [r.length,r[0]===a,r[1]]`, expected: [2,true,3], steps: 2},
  {name: "length captured before getter shrinks source", source: `const a=[1,2];Object.defineProperty(a,0,{get(){a.length=0;mark(1);return 1},configurable:true});const r=[].concat(a);return [r.length,Object.keys(r),r[0]]`, expected: [2,["0"],1], steps: 1},
  {name: "changed length conversion hook", source: `const length={get valueOf(){Object.defineProperty(this,'valueOf',{value:()=>{throw 'reread'}});mark(1);return function(){mark(2);return 1}}};return [].concat({[Symbol.isConcatSpreadable]:true,length,0:3})`, expected: [3], steps: 2},
  {name: "generator called by spread getter", source: `function* gen(){mark(1);return true}const g=gen();return [].concat({get [Symbol.isConcatSpreadable](){return g.next().value},length:1,0:3})`, expected: [3], steps: 1},
  {name: "revoked proxy after spreadability", source: `const pair=Proxy.revocable([3],{get(t,k,r){if(k===Symbol.isConcatSpreadable){pair.revoke();mark(1);return true}return Reflect.get(t,k,r)}});try{[].concat(pair.proxy)}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "bound concat boxes receiver", source: `Object.defineProperty(String.prototype,Symbol.isConcatSpreadable,{get(){mark(1);return false}});const r=Array.prototype.concat.bind('ab')(3);return [r.length,r[0] instanceof String,r[0].valueOf(),r[1]]`, expected: [2,true,"ab",3], steps: 1},
  {name: "typed result conversion before rejected length write", source: `let result;const a=[{valueOf(){mark(1);return 3}}];a.constructor={[Symbol.species]:function(){return result=new Int32Array(1)}};try{a.concat()}catch(e){return [e instanceof TypeError,result[0]]}`, expected: [true,3], steps: 1},
])("retains array concat progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated concat prefix");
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
      if (index <= step) throw new Error("Repeated concat prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains the partial concatenation after its source releases an element", async () => {
  const source = `let value={payload:'a'.repeat(8000)};return [].concat({[Symbol.isConcatSpreadable]:true,length:2,get 0(){const result=value;value=null;return result},get 1(){mark();return 2}})`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  const expected = [{payload: "a".repeat(8000)},2];
  try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: expected});}
  const bindings = {mark: () => {throw new Error("Repeated concat getter");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: expected});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
