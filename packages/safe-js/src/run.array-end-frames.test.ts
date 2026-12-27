import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  ...[
    {method: "push", input: "[1]", args: "2,3", expected: [3,[1,2,3]], steps: 4},
    {method: "pop", input: "[1,2]", args: "", expected: [2,[1]], steps: 4},
    {method: "shift", input: "[1,2,3]", args: "", expected: [1,[2,3]], steps: 10},
    {method: "unshift", input: "[1,2]", args: "3", expected: [3,[3,1,2]], steps: 9},
  ].map(({method,input,args,expected,steps})=>({name: method+" proxy operation order", source: `let calls=0;const target=${input};const a=new Proxy(target,{get(t,k,r){mark(++calls);return Reflect.get(t,k,r)},has(t,k){mark(++calls);return Reflect.has(t,k)},set(t,k,v,r){mark(++calls);return Reflect.set(t,k,v,r)},deleteProperty(t,k){mark(++calls);return Reflect.deleteProperty(t,k)}});const result=Array.prototype.${method}.call(a${args ? ','+args : ''});return [result,target]`, expected, steps})),
  ...["push", "pop", "shift", "unshift"].map(method=>({name: method+" empty length conversion and write", source: `const a={get length(){mark(1);return {valueOf(){mark(2);return 0}}},set length(v){mark(3);this.saved=v}};const result=Array.prototype.${method}.call(a);return [result,a.saved]`, expected: [method === "push" || method === "unshift" ? 0 : undefined,0], steps: 3})),
  {name: "shift sparse source deletion", source: `let calls=0;const target=[1,,3];const a=new Proxy(target,{set(t,k,v,r){mark(++calls);return Reflect.set(t,k,v,r)},deleteProperty(t,k){mark(++calls);return Reflect.deleteProperty(t,k)}});const result=Array.prototype.shift.call(a);return [result,target.length,Object.keys(target),target[1]]`, expected: [1,2,["1"],3], steps: 4},
  {name: "unshift sparse source deletion", source: `let calls=0;const target=[,2];const a=new Proxy(target,{set(t,k,v,r){mark(++calls);return Reflect.set(t,k,v,r)},deleteProperty(t,k){mark(++calls);return Reflect.deleteProperty(t,k)}});const result=Array.prototype.unshift.call(a,3);return [result,Object.keys(target),target[0],target[2]]`, expected: [3,["0","2"],3,2], steps: 4},
  {name: "push captures length before conversion mutates receiver", source: `const a={get length(){mark(1);return {valueOf(){Object.defineProperty(a,'length',{value:10,writable:true});mark(2);return 1}}},0:'a'};const r=Array.prototype.push.call(a,'b');return [r,a.length,a[0],a[1]]`, expected: [2,2,"a","b"], steps: 2},
  {name: "pop captures return value before deletion", source: `const target=[{x:1}];const a=new Proxy(target,{deleteProperty(t,k){const r=Reflect.deleteProperty(t,k);mark(1);return r},set(t,k,v,r){mark(2);return Reflect.set(t,k,v,r)}});const r=Array.prototype.pop.call(a);return [r.x,target.length]`, expected: [1,0], steps: 2},
  {name: "shift preserves original length after getter shrinks source", source: `const a=[1,2,3];Object.defineProperty(a,0,{get(){a.length=1;mark(1);return 1},configurable:true});const r=a.shift();return [r,a.length,Object.keys(a)]`, expected: [1,2,[]], steps: 1},
  {name: "unshift skips movement with no arguments", source: `const a=new Proxy({length:2},{get(t,k,r){if(k!=='length')throw k;mark(1);return Reflect.get(t,k,r)},has(){throw 'has'},set(t,k,v,r){if(k!=='length')throw k;mark(2);return Reflect.set(t,k,v,r)}});return Array.prototype.unshift.call(a)`, expected: 2, steps: 2},
  ...["push","unshift"].map(method=>({name: method+" overflow before indexed access", source: `const a=new Proxy({length:{valueOf(){mark(1);return Number.MAX_SAFE_INTEGER}}},{set(){throw 'set'},has(){throw 'has'}});try{Array.prototype.${method}.call(a,1)}catch(e){return e instanceof TypeError}`, expected: true, steps: 1})),
  {name: "push failed write preserves earlier insertion", source: `const target=[];const a=new Proxy(target,{set(t,k,v,r){mark(Number(k)+1);return k==='1'?false:Reflect.set(t,k,v,r)}});try{Array.prototype.push.call(a,1,2)}catch(e){return [e instanceof TypeError,target]}`, expected: [true,[1]], steps: 2},
  {name: "pop failed length setter preserves deletion", source: `const target=[1];const a=new Proxy(target,{set(){mark(1);return false}});try{Array.prototype.pop.call(a)}catch(e){return [e instanceof TypeError,target.length,Object.keys(target)]}`, expected: [true,1,[]], steps: 1},
  {name: "shift failed delete preserves earlier movement", source: `const target=[1,2];const a=new Proxy(target,{deleteProperty(){mark(1);return false}});try{Array.prototype.shift.call(a)}catch(e){return [e instanceof TypeError,target]}`, expected: [true,[2,2]], steps: 1},
  {name: "unshift reads inherited source", source: `const a=Object.create({get 0(){mark(1);return 1},set 0(v){mark(2);this.first=v}});a.length=1;const r=Array.prototype.unshift.call(a,3);return [r,a.first,a[1]]`, expected: [2,3,1], steps: 2},
  {name: "throwing conversion preserves thrown identity", source: `const thrown={};try{Array.prototype.pop.call({length:{valueOf(){mark(1);throw thrown}}})}catch(e){return e===thrown}`, expected: true, steps: 1},
])("retains array end operation progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated array end prefix");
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
      if (index <= step) throw new Error("Repeated array end prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it.each(["pop", "shift"])("retains %s return value after removing its source", async method => {
  const source = `const target=[{payload:'a'.repeat(8000)}];const a=new Proxy(target,{deleteProperty(t,k){const result=Reflect.deleteProperty(t,k);mark();return result}});const result=Array.prototype.${method}.call(a);return result.payload.length`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: 8000});}
  const bindings = {mark: () => {throw new Error("Repeated removal");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: 8000});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
