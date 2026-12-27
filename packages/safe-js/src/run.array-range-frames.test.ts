import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "fill length and bound conversions", source: `const a={get length(){mark(1);return {valueOf(){mark(2);return 2}}}};const r=Array.prototype.fill.call(a,9,{valueOf(){mark(3);return 0}},{valueOf(){mark(4);return 2}});return [r===a,a[0],a[1]]`, expected: [true,9,9], steps: 4},
  {name: "fill successive proxy writes", source: `const a=new Proxy({length:2},{set(t,k,v,r){mark(Number(k)+1);return Reflect.set(t,k,v,r)}});Array.prototype.fill.call(a,9);return [a[0],a[1]]`, expected: [9,9], steps: 2},
  {name: "fill inherited setter", source: `const a=Object.create({set 0(v){mark(1);this.saved=v}});a.length=1;Array.prototype.fill.call(a,9);return [a.saved,Object.hasOwn(a,'0')]`, expected: [9,false], steps: 1},
  {name: "fill changed conversion hook", source: `const start={get valueOf(){Object.defineProperty(this,'valueOf',{value:()=>{throw 'reread'}});mark(1);return function(){mark(2);return 0}}};return [1,2].fill(9,start)`, expected: [9,9], steps: 2},
  {name: "copyWithin target and bounds", source: `return [1,2,3].copyWithin({valueOf(){mark(1);return 1}},{valueOf(){mark(2);return 0}},{valueOf(){mark(3);return 2}})`, expected: [1,1,2], steps: 3},
  {name: "copyWithin has, get and set", source: `const a=new Proxy({length:2,0:3},{has(t,k){mark(1);return Reflect.has(t,k)},get(t,k,r){if(k==='0')mark(2);return Reflect.get(t,k,r)},set(t,k,v,r){mark(3);return Reflect.set(t,k,v,r)}});const r=Array.prototype.copyWithin.call(a,1,0,1);return [r===a,a[1]]`, expected: [true,3], steps: 3},
  {name: "copyWithin deletes absent source", source: `const a=new Proxy({length:2,1:3},{has(t,k){mark(1);return Reflect.has(t,k)},deleteProperty(t,k){mark(2);return Reflect.deleteProperty(t,k)}});Array.prototype.copyWithin.call(a,1,0,1);return Object.keys(a)`, expected: ["length"], steps: 2},
  {name: "copyWithin descending overlapping writes", source: `let calls=0;const a=new Proxy([1,2,3,4],{set(t,k,v,r){mark(++calls);return Reflect.set(t,k,v,r)}});a.copyWithin(1,0,3);return Array.from(a)`, expected: [1,1,2,3], steps: 3},
  {name: "fill captured length after shrink", source: `const a=[1,2];return a.fill(9,{valueOf(){a.length=0;mark(1);return 0}})`, expected: [9,9], steps: 1},
  {name: "copyWithin captured length after shrink", source: `const a=[1,2,3];return a.copyWithin({valueOf(){a.length=1;mark(1);return 1}},0,2)`, expected: [1,1], steps: 1},
  {name: "overlapping copy observes source deletion", source: `let calls=0;const a=[1,2,3,4];const p=new Proxy(a,{set(t,k,v,r){if(k==='3')delete t[0];mark(++calls);return Reflect.set(t,k,v,r)},deleteProperty(t,k){mark(++calls);return Reflect.deleteProperty(t,k)}});p.copyWithin(1,0,3);return [Object.keys(a),a[2],a[3]]`, expected: [["2","3"],2,3], steps: 3},
  {name: "fill does not convert stored value", source: `const value={valueOf(){throw 'unused'}};const a={length:1,set 0(v){mark(1);this.saved=v}};Array.prototype.fill.call(a,value);return a.saved===value`, expected: true, steps: 1},
  {name: "fill frozen target rejects after conversion", source: `const a=Object.freeze([1]);try{a.fill(9,{valueOf(){mark(1);return 0}})}catch(e){return [e instanceof TypeError,a[0]]}`, expected: [true,1], steps: 1},
  {name: "copyWithin rejected deletion", source: `const a=new Proxy({length:2,1:3},{deleteProperty(){mark(1);return false}});try{Array.prototype.copyWithin.call(a,1,0,1)}catch(e){return [e instanceof TypeError,a[1]]}`, expected: [true,3], steps: 1},
  {name: "copyWithin throwing getter", source: `const thrown={};const a={length:2,get 0(){mark(1);throw thrown},1:3};try{Array.prototype.copyWithin.call(a,1,0,1)}catch(e){return [e===thrown,a[1]]}`, expected: [true,3], steps: 1},
  {name: "bound fill boxes string before failed write", source: `try{Array.prototype.fill.bind('ab')(9,{valueOf(){mark(1);return 0}})}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "nested range operations", source: `const a={length:1,set 0(v){const b={length:2,0:v,set 1(x){mark(1);this.saved=x}};Array.prototype.copyWithin.call(b,1,0,1);mark(2);this.saved=b.saved}};Array.prototype.fill.call(a,9);return a.saved`, expected: 9, steps: 2},
  {name: "copyWithin generator setter", source: `function* gen(){mark(1);return 3}const g=gen();const a={length:2,0:9,set 1(v){g.next();this.saved=v}};Array.prototype.copyWithin.call(a,1,0,1);return a.saved`, expected: 9, steps: 1},
  {name: "empty fill still converts bounds", source: `return [].fill(9,{valueOf(){mark(1);return 0}},{valueOf(){mark(2);return 0}})`, expected: [], steps: 2},
])("retains array range operation progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated array range prefix");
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
      if (index <= step) throw new Error("Repeated array range prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains the copied value while its setter has released it", async () => {
  const source = `let value={payload:'a'.repeat(8000)};const a={length:2,get 0(){const result=value;value=null;return result},set 1(v){v=null;mark();this.done=true}};Array.prototype.copyWithin.call(a,1,0,1);return a.done`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: true});}
  const bindings = {mark: () => {throw new Error("Repeated range setter");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: true});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
