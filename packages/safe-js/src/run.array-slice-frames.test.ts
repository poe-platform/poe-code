import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "length and bounds conversions", source: `const a={0:3,get length(){mark(1);return {valueOf(){mark(2);return 1}}}};return Array.prototype.slice.call(a,{valueOf(){mark(3);return 0}},{valueOf(){mark(4);return 1}})`, expected: [3], steps: 4},
  {name: "has and get traps", source: `const a=new Proxy({length:1,0:3},{has(t,k){mark(1);return Reflect.has(t,k)},get(t,k,r){if(k==='0')mark(2);return Reflect.get(t,k,r)}});return Array.prototype.slice.call(a)`, expected: [3], steps: 2},
  {name: "constructor and species getters", source: `const a=[3];Object.defineProperty(a,'constructor',{get(){mark(1);return {get [Symbol.species](){mark(2);return Array}}}});return a.slice()`, expected: [3], steps: 2},
  {name: "species construction", source: `const a=[3];a.constructor={[Symbol.species]:class {constructor(n){mark(1);this.length=n}}};const r=a.slice();return [r.length,r[0]]`, expected: [1,3], steps: 1},
  {name: "result definition and length write", source: `const a=[3];a.constructor={[Symbol.species]:function(){return new Proxy({},{defineProperty(t,k,d){mark(1);return Reflect.defineProperty(t,k,d)},set(t,k,v){mark(2);t[k]=v;return true}})}};const r=a.slice();return [r.length,r[0]]`, expected: [1,3], steps: 2},
  {name: "sparse result and inherited value", source: `const a=Object.create({get 1(){mark(1);return 3}});a.length=3;const r=Array.prototype.slice.call(a);return [r.length,Object.keys(r),r[1]]`, expected: [3,["1"],3], steps: 1},
  {name: "successive elements", source: `return Array.prototype.slice.call({length:2,get 0(){mark(1);return 3},get 1(){mark(2);return 4}})`, expected: [3,4], steps: 2},
  {name: "nested slice", source: `return Array.prototype.slice.call({length:1,get 0(){const r=Array.prototype.slice.call({length:1,get 0(){mark(1);return 3}});mark(2);return r}})`, expected: [[3]], steps: 2},
  {name: "length captured before bounds mutate it", source: `const a=[1,2,3];const r=a.slice({valueOf(){a.length=0;mark(1);return -2}});return [r.length,Object.keys(r)]`, expected: [2,[]], steps: 1},
  {name: "changed conversion hook", source: `const start={get valueOf(){Object.defineProperty(this,'valueOf',{value:()=>{throw 'reread'}});mark(1);return function(){mark(2);return 0}}};return [3].slice(start)`, expected: [3], steps: 2},
  {name: "empty slice still converts bounds and constructs species", source: `const a=[];a.constructor={[Symbol.species]:function(n){mark(3);return {length:n}}};return a.slice({valueOf(){mark(1);return 0}},{valueOf(){mark(2);return 0}})`, expected: {length: 0}, steps: 3},
  {name: "species aliases the source", source: `const a=[1,2,3];Object.defineProperty(a,1,{get(){mark(2);return 2},configurable:true});Object.defineProperty(a,2,{get(){mark(3);return 3},configurable:true});a.constructor={[Symbol.species]:function(){mark(1);return a}};const r=a.slice(1);return [r===a,r.length,r[0],r[1]]`, expected: [true,2,2,3], steps: 3},
  {name: "typed result conversion before rejected length write", source: `let result;const a=[{valueOf(){mark(1);return 3}}];a.constructor={[Symbol.species]:function(n){return result=new Int32Array(n)}};try{a.slice()}catch(e){return [e instanceof TypeError,result[0]]}`, expected: [true,3], steps: 1},
  {name: "generator called by getter", source: `function* gen(){mark(1);yield 3;mark(2);yield 4}const g=gen();return Array.prototype.slice.call({length:2,get 0(){return g.next().value},get 1(){return g.next().value}})`, expected: [3,4], steps: 2},
  {name: "throwing getter identity", source: `const thrown={};try{Array.prototype.slice.call({length:1,get 0(){mark(1);throw thrown}})}catch(e){return e===thrown}`, expected: true, steps: 1},
  {name: "bound slice", source: `return Array.prototype.slice.bind({get length(){mark(1);return 1},0:3})()`, expected: [3], steps: 1},
])("retains array slice progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated slice prefix");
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
      if (index <= step) throw new Error("Repeated slice prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains the partial slice after its source releases a copied element", async () => {
  const source = `let value={payload:'a'.repeat(8000)};return Array.prototype.slice.call({length:2,get 0(){const result=value;value=null;return result},get 1(){mark();return 2}})`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  const expected = [{payload: "a".repeat(8000)},2];
  try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: expected});}
  const bindings = {mark: () => {throw new Error("Repeated slice getter");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: expected});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
