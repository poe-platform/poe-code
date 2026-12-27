import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "length, depth and nested reads", source: `const child=[2];Object.defineProperty(child,0,{get(){mark(5);return 2}});const a={get length(){mark(1);return {valueOf(){mark(2);return 1}}},get 0(){mark(4);return child}};return Array.prototype.flat.call(a,{valueOf(){mark(3);return 1}})`, expected: [2], steps: 5},
  {name: "multiple nested levels", source: `const inner=[3];Object.defineProperty(inner,0,{get(){mark(2);return 3}});const child=[inner];Object.defineProperty(child,0,{get(){mark(1);return inner}});return [child].flat(Infinity)`, expected: [3], steps: 2},
  {name: "top-level proxy operations", source: `let calls=0;const a=new Proxy([1,[2]],{get(t,k,r){mark(++calls);return Reflect.get(t,k,r)},has(t,k){mark(++calls);return Reflect.has(t,k)}});return Array.prototype.flat.call(a,2)`, expected: [1,2], steps: 6},
  {name: "species lookup and construction", source: `const a=[[1],2];a.constructor={get [Symbol.species](){mark(1);return function(n){mark(2);this.requested=n}}};const r=a.flat();return [r[0],r[1],r.requested,r.length]`, expected: [1,2,0,undefined], steps: 2},
  {name: "result proxy definitions", source: `let calls=0;const a=[[1],2];a.constructor={ [Symbol.species]:function(){return new Proxy({}, {defineProperty(t,k,d){mark(++calls);return Reflect.defineProperty(t,k,d)},set(){throw 'set'}})}};const r=a.flat();return [r[0],r[1],r.length]`, expected: [1,2,undefined], steps: 2},
  {name: "inherited nested element", source: `const child=[,];const proto=Object.create(Array.prototype);Object.defineProperty(proto,0,{get(){mark(1);return 1}});Object.setPrototypeOf(child,proto);return [child].flat()`, expected: [1], steps: 1},
  {name: "zero depth does not read nested accessors", source: `const child=[1];Object.defineProperty(child,0,{get(){throw 'nested'}});const a={length:1,get 0(){mark(1);return child}};const r=Array.prototype.flat.call(a,0);return [r.length,r[0]===child]`, expected: [1,true], steps: 1},
  {name: "nested proxy length conversion", source: `const child=new Proxy([1],{get(t,k,r){if(k==='length'){mark(1);return {valueOf(){mark(2);return 1}}}if(k==='0')mark(4);return Reflect.get(t,k,r)},has(t,k){mark(3);return Reflect.has(t,k)}});return [child].flat()`, expected: [1], steps: 4},
  {name: "captured depth conversion hook", source: `const depth={get valueOf(){Object.defineProperty(this,'valueOf',{value:()=>{throw 'reread'}});mark(1);return function(){mark(2);return 1}}};return [[1],[2]].flat(depth)`, expected: [1,2], steps: 2},
  {name: "child length survives source growth", source: `const child=[1];Object.defineProperty(child,0,{get(){child[1]=2;mark(1);return 1}});return [child].flat()`, expected: [1], steps: 1},
  {name: "child length survives source shrink", source: `const child=[1,2,3];Object.defineProperty(child,0,{get(){child.length=0;mark(1);return 1},configurable:true});return [child].flat()`, expected: [1], steps: 1},
  {name: "species aliases source", source: `const child=[1,2];Object.defineProperty(child,0,{get(){mark(2);return 1}});Object.defineProperty(child,1,{get(){mark(3);return 2}});const a=[child,3];a.constructor={ [Symbol.species]:function(){mark(1);return a}};const r=a.flat();delete a.constructor;return [r===a,a]`, expected: [true,[1,2,2]], steps: 3},
  {name: "failing result definition preserves completed prefix", source: `let result;const a=[1,2];a.constructor={ [Symbol.species]:function(){result={};return new Proxy(result,{defineProperty(t,k,d){mark(Number(k)+1);return k==='1'?false:Reflect.defineProperty(t,k,d)}})}};try{a.flat()}catch(e){return [e instanceof TypeError,result[0],Object.keys(result)]}`, expected: [true,1,["0"]], steps: 2},
  {name: "revoked child fails after saved length getter", source: `const pair=Proxy.revocable([1],{get(t,k,r){if(k==='length'){pair.revoke();mark(1);return 1}return Reflect.get(t,k,r)}});try{[pair.proxy].flat()}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "generator within nested getter", source: `function* g(){mark(1);yield [1];mark(2);yield [2]}const it=g();const a=[0,0];Object.defineProperty(a,0,{get(){return it.next().value}});Object.defineProperty(a,1,{get(){return it.next().value}});return a.flat()`, expected: [1,2], steps: 2},
  {name: "deep saved traversal stack", source: `const leaf=[1];Object.defineProperty(leaf,0,{get(){mark(1);return 1}});let a=leaf;for(let i=0;i<128;i++)a=[a];return a.flat(Infinity)`, expected: [1], steps: 1},
])("retains flat progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step=1; step<=steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated flat prefix");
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
      if (index <= step) throw new Error("Repeated flat prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains output already copied from a released source", async () => {
  const source = `let value={payload:'a'.repeat(8000)};const a={length:2,get 0(){const result=value;value=null;return result},get 1(){mark();return 2}};const result=Array.prototype.flat.call(a);return [result[0].payload.length,result[1]]`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: [8000,2]});}
  const bindings = {mark: () => {throw new Error("Repeated flat getter");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: [8000,2]});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
