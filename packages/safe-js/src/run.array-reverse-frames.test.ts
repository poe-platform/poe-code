import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "length conversion, reads and writes", source: `const a={get length(){mark(1);return {valueOf(){mark(2);return 2}}},get 0(){mark(3);return 1},get 1(){mark(4);return 2},set 0(v){mark(5);this.lower=v},set 1(v){mark(6);this.upper=v}};const r=Array.prototype.reverse.call(a);return [r===a,a.lower,a.upper]`, expected: [true,2,1], steps: 6},
  {name: "proxy property operation order", source: `const target=[1,2];const a=new Proxy(target,{get(t,k,r){if(k==='length')mark(1);if(k==='0')mark(3);if(k==='1')mark(5);return Reflect.get(t,k,r)},has(t,k){mark(k==='0'?2:4);return Reflect.has(t,k)},set(t,k,v,r){mark(k==='0'?6:7);return Reflect.set(t,k,v,r)}});a.reverse();return target`, expected: [2,1], steps: 7},
  {name: "lower hole moves upper element", source: `const target=[,2];const a=new Proxy(target,{has(t,k){mark(k==='0'?1:2);return Reflect.has(t,k)},get(t,k,r){if(k==='1')mark(3);return Reflect.get(t,k,r)},set(t,k,v,r){mark(4);return Reflect.set(t,k,v,r)},deleteProperty(t,k){mark(5);return Reflect.deleteProperty(t,k)}});a.reverse();return [Object.keys(target),target[0]]`, expected: [["0"],2], steps: 5},
  {name: "upper hole moves lower element", source: `const target=[1,,];const a=new Proxy(target,{has(t,k){mark(k==='0'?1:3);return Reflect.has(t,k)},get(t,k,r){if(k==='0')mark(2);return Reflect.get(t,k,r)},set(t,k,v,r){mark(5);return Reflect.set(t,k,v,r)},deleteProperty(t,k){mark(4);return Reflect.deleteProperty(t,k)}});a.reverse();return [Object.keys(target),target[1]]`, expected: [["1"],1], steps: 5},
  {name: "two holes only test presence", source: `const target=new Array(2);const a=new Proxy(target,{has(t,k){mark(Number(k)+1);return false},set(){throw 'write'},deleteProperty(){throw 'delete'}});a.reverse();return [target.length,Object.keys(target)]`, expected: [2,[]], steps: 2},
  {name: "successive pairs", source: `let calls=0;const target=[1,2,3,4];const a=new Proxy(target,{set(t,k,v,r){mark(++calls);return Reflect.set(t,k,v,r)}});a.reverse();return target`, expected: [4,3,2,1], steps: 4},
  {name: "throwing getter identity", source: `const thrown={};try{Array.prototype.reverse.call({length:2,get 0(){mark(1);throw thrown},1:2})}catch(e){return e===thrown}`, expected: true, steps: 1},
  {name: "changed length conversion hook", source: `const length={get valueOf(){Object.defineProperty(this,'valueOf',{value:()=>{throw 'reread'}});mark(1);return function(){mark(2);return 2}}};const a={length,0:1,1:2};Array.prototype.reverse.call(a);return [a[0],a[1]]`, expected: [2,1], steps: 2},
  {name: "captured length survives source shrink", source: `const a=[1,2,3,4];Object.defineProperty(a,0,{get(){a.length=1;mark(1);return 1},configurable:true});a.reverse();return [Object.keys(a),a.length,a[3]]`, expected: [["3"],4,1], steps: 1},
  {name: "upper read changes lower property", source: `const a={length:2,get 0(){mark(1);return 1},get 1(){Object.defineProperty(this,'0',{value:99,writable:true});mark(2);return 2},set 1(v){this.upper=v}};Array.prototype.reverse.call(a);return [a[0],a.upper]`, expected: [2,1], steps: 2},
  {name: "first write mutates opposite destination", source: `const target=[1,2];const a=new Proxy(target,{set(t,k,v,r){if(k==='0')t[1]=99;mark(k==='0'?1:2);return Reflect.set(t,k,v,r)}});a.reverse();return target`, expected: [2,1], steps: 2},
  {name: "rejected delete retains completed write", source: `const target=[,2];const a=new Proxy(target,{deleteProperty(){mark(1);return false}});try{a.reverse()}catch(e){return [e instanceof TypeError,target[0],target[1]]}`, expected: [true,2,2], steps: 1},
  {name: "nested reverse", source: `let calls=0;const a={length:2,get 0(){return 1},set 0(v){const b=new Proxy([1,2],{set(t,k,v,r){mark(++calls);return Reflect.set(t,k,v,r)}});b.reverse();mark(3);this.lower=v},1:2};Array.prototype.reverse.call(a);return [a.lower,a[1]]`, expected: [2,1], steps: 3},
  {name: "generator called by getters", source: `function* gen(){mark(1);yield 1;mark(2);yield 2}const g=gen();const a={length:2,get 0(){return g.next().value},get 1(){return g.next().value},set 0(v){this.lower=v},set 1(v){this.upper=v}};Array.prototype.reverse.call(a);return [a.lower,a.upper]`, expected: [2,1], steps: 2},
  {name: "bound reverse", source: `const a={get length(){mark(1);return 2},0:1,1:2};const r=Array.prototype.reverse.bind(a)();return [r===a,a[0],a[1]]`, expected: [true,2,1], steps: 1},
])("retains array reverse progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated reverse prefix");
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
      if (index <= step) throw new Error("Repeated reverse prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains the upper value while its destination setter releases it", async () => {
  const source = `let value={payload:'a'.repeat(8000)};const a={length:2,get 0(){return 1},set 0(v){v=null;mark();this.done=true},get 1(){const result=value;value=null;return result},set 1(v){this.upper=v}};Array.prototype.reverse.call(a);return [a.done,a.upper]`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: [true,1]});}
  const bindings = {mark: () => {throw new Error("Repeated reverse setter");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: [true,1]});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
