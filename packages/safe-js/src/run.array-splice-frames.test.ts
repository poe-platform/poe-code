import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "length and argument conversion", source: `const a={get length(){mark(1);return {valueOf(){mark(2);return 3}}},set length(v){mark(7);this.saved=v},0:1,1:2,2:3};const r=Array.prototype.splice.call(a,{valueOf(){mark(3);return 1}},{valueOf(){mark(4);return 1}},4);return [r,a.saved,a[0],a[1],a[2]]`, expected: [[2],3,1,4,3], steps: [1,2,3,4,7]},
  {name: "shorter replacement moves then deletes", source: `let calls=0;const target=[1,2,3,4];const a=new Proxy(target,{set(t,k,v,r){mark(++calls);return Reflect.set(t,k,v,r)},deleteProperty(t,k){mark(++calls);return Reflect.deleteProperty(t,k)}});const r=Array.prototype.splice.call(a,1,2,5);return [r,target]`, expected: [[2,3],[1,5,4]], steps: [1,2,3,4]},
  {name: "longer replacement moves backwards", source: `let calls=0;const target=[1,2,3,4];const a=new Proxy(target,{set(t,k,v,r){mark(++calls);return Reflect.set(t,k,v,r)}});const r=Array.prototype.splice.call(a,1,1,5,6);return [r,target]`, expected: [[2],[1,5,6,3,4]], steps: [1,2,3,4,5]},
  {name: "removed getters before source mutation", source: `const a={length:3,0:1,get 1(){mark(1);return 2},get 2(){mark(2);return 3},set 1(v){mark(3);this.saved=v}};const r=Array.prototype.splice.call(a,1,2,4);return [r,a.length,a.saved]`, expected: [[2,3],2,4], steps: [1,2,3]},
  {name: "species getter and constructor", source: `const a=[1,2];a.constructor={get [Symbol.species](){mark(1);return function(n){mark(2);this.length=n}}};const r=a.splice(0,1);return [r[0],r.length,a[0],a.length]`, expected: [1,1,2,1], steps: [1,2]},
  {name: "removed result proxy definitions and length", source: `let calls=0;const a=[1,2];a.constructor={ [Symbol.species]:function(){return new Proxy({}, {defineProperty(t,k,d){mark(++calls);return Reflect.defineProperty(t,k,d)},set(t,k,v){mark(++calls);t[k]=v;return true}})}};const r=a.splice(0,2);return [r[0],r[1],r.length,a.length]`, expected: [1,2,2,0], steps: [1,2,3]},
  {name: "sparse shift deletes destination", source: `let calls=0;const target=[1,2,,4];const a=new Proxy(target,{set(t,k,v,r){mark(++calls);return Reflect.set(t,k,v,r)},deleteProperty(t,k){mark(++calls);return Reflect.deleteProperty(t,k)}});const r=Array.prototype.splice.call(a,0,2,5);return [r,target.length,Object.keys(target),target[0],target[2]]`, expected: [[1,2],3,["0","2"],5,4], steps: [1,2,3,4,5]},
  {name: "no arguments still writes result and receiver lengths", source: `const a={get length(){mark(1);return 0},set length(v){mark(2);this.saved=v}};const r=Array.prototype.splice.call(a);return [r,a.saved]`, expected: [[],0], steps: [1,2]},
  {name: "complete proxy operation order", source: `let calls=0;const target=[1,2,3];const a=new Proxy(target,{get(t,k,r){mark(++calls);return Reflect.get(t,k,r)},has(t,k){mark(++calls);return Reflect.has(t,k)},set(t,k,v,r){mark(++calls);return Reflect.set(t,k,v,r)}});const r=Array.prototype.splice.call(a,1,1,4,5);return [r,target]`, expected: [[2],[1,4,5,3]], steps: [1,2,3,4,5,6,7,8,9,10]},
  {name: "captured length before start mutates source", source: `const a=[1,2,3];const r=a.splice({valueOf(){a.length=1;mark(1);return 1}},1,4);return [r.length,Object.keys(r),a.length,Object.keys(a),a[1]]`, expected: [1,[],3,["0","1"],4], steps: [1]},
  {name: "captured conversion hook", source: `const start={get valueOf(){Object.defineProperty(this,'valueOf',{value:()=>{throw 'reread'}});mark(1);return function(){mark(2);return 1}}};const a=[1,2,3];const r=a.splice(start,1);return [r,a]`, expected: [[2],[1,3]], steps: [1,2]},
  {name: "species aliases source", source: `const a=[1,2,3];a.constructor={ [Symbol.species]:function(){mark(1);return a}};const r=a.splice(1,1,9);delete a.constructor;return [r===a,a.length,Object.keys(a),a[0],a[1]]`, expected: [true,3,["0","1"],2,9], steps: [1]},
  {name: "rejected result definition leaves source unchanged", source: `const a=[1,2];a.constructor={ [Symbol.species]:function(){return new Proxy({}, {defineProperty(){mark(1);return false}})}};try{a.splice(0,1)}catch(e){return [e instanceof TypeError,a[0],a[1],a.length]}`, expected: [true,1,2,2], steps: [1]},
  {name: "failed tail deletion preserves earlier move", source: `const target=[1,2,3];const a=new Proxy(target,{deleteProperty(){mark(1);return false}});try{Array.prototype.splice.call(a,0,2)}catch(e){return [e instanceof TypeError,target]}`, expected: [true,[3,2,3]], steps: [1]},
  {name: "failed final length preserves insertion", source: `const target=[1,2];const a=new Proxy(target,{set(t,k,v,r){if(k==='length'){mark(1);return false}return Reflect.set(t,k,v,r)}});try{Array.prototype.splice.call(a,1,1,3,4)}catch(e){return [e instanceof TypeError,target]}`, expected: [true,[1,3,4]], steps: [1]},
  {name: "overflow before species lookup", source: `const a=new Proxy({length:Number.MAX_SAFE_INTEGER},{get(t,k,r){if(k!=='length')throw k;return Reflect.get(t,k,r)}});try{Array.prototype.splice.call(a,{valueOf(){mark(1);return 0}},0,1)}catch(e){return e instanceof TypeError}`, expected: true, steps: [1]},
  {name: "nested splice in destination setter", source: `const a={length:2,0:1,get 1(){return 2},set 1(v){const b=[1,2];b.splice({valueOf(){mark(1);return 0}},1,4);mark(2);this.saved=[v,b]}};const r=Array.prototype.splice.call(a,1,1,3);return [r,a.saved]`, expected: [[2],[3,[4,2]]], steps: [1,2]},
  {name: "generator in removed getter", source: `function* g(){mark(1);yield 1;mark(2);yield 2}const it=g();const a={length:2,get 0(){return it.next().value},get 1(){return it.next().value}};return Array.prototype.splice.call(a,0,2)`, expected: [1,2], steps: [1,2]},
  {name: "exact near-limit movement across checkpoints", source: `const n=Number.MAX_SAFE_INTEGER;const a={length:n,get [n-1](){mark(1);return 'tail'},set [n-2](v){mark(2);this.tail=v}};const r=Array.prototype.splice.call(a,-5,4,'a','b','c');return [r.length,a.length,a.tail,a[n-3]]`, expected: [4,Number.MAX_SAFE_INTEGER-1,"tail","c"], steps: [1,2]},
])("retains splice progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (const step of steps) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated splice prefix");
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
      if (index <= step) throw new Error("Repeated splice prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains removed values while the final length setter is suspended", async () => {
  const source = `const target=[{payload:'a'.repeat(8000)}];const a=new Proxy(target,{set(t,k,v,r){if(k==='length')mark();return Reflect.set(t,k,v,r)}});const result=Array.prototype.splice.call(a,0,1);return result[0].payload.length`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: 8000});}
  const bindings = {mark: () => {throw new Error("Repeated splice length setter");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: 8000});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
