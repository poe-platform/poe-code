import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

// Current EvaluatePropertyAccessWithExpressionKey defers ToPropertyKey until GetValue/PutValue.
it.each([
  {name: "typed inherited readonly property", source: `const key={toString(){mark(1);return "BYTES_PER_ELEMENT"}};const a=new Float32Array(1);try{a[key]=8}catch(e){return [e instanceof TypeError,a.BYTES_PER_ELEMENT,Object.hasOwn(a,"BYTES_PER_ELEMENT")]}`, expected: [true,4,false], steps: 1},
  {name: "typed own readonly property", source: `const key={toString(){mark(1);return "x"}};const a=new Uint8Array(1);Object.defineProperty(a,"x",{value:3});try{a[key]=8}catch(e){return [e instanceof TypeError,a.x]}`, expected: [true,3], steps: 1},
  {name: "typed nonextensible property", source: `const key={toString(){mark(1);return "x"}};const a=Object.preventExtensions(new Uint8Array(1));try{a[key]=8}catch(e){return [e instanceof TypeError,Object.hasOwn(a,"x")]}`, expected: [true,false], steps: 1},
  {name: "typed sloppy refusal", source: `return Function("mark","const key={toString(){mark(1);return 'BYTES_PER_ELEMENT'}};const a=new Float32Array(1);return [a[key]=8,a.BYTES_PER_ELEMENT,Object.hasOwn(a,'BYTES_PER_ELEMENT')]")(mark)`, expected: [8,4,false], steps: 1},
  {name: "undefined assigned value", source: `const o={set x(v){mark(1);this.saved=v===undefined}};o.x=undefined;return o.saved`, expected: true, steps: 1},
  {name: "primitive receiver", source: `let result;Object.defineProperty(Number.prototype,"x",{set(v){"use strict";mark(1);result=[typeof this,this,v]}});(3).x=7;return result`, expected: ["number",3,7], steps: 1},
  {name: "strict refusal", source: `const p=new Proxy({},{set(){mark(1);return false}});try{p.x=7}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "sloppy refusal", source: `return Function("mark","const p=new Proxy({},{set(){mark(1);return false}});return p.x=7")(mark)`, expected: 7, steps: 1},
  {name: "removed inherited setter", source: `const base={set x(v){Object.setPrototypeOf(o,null);mark(1);this.saved=v}};const o=Object.create(base);o.x=7;return o.saved`, expected: 7, steps: 1},
  {name: "revoked set trap", source: `const r=Proxy.revocable({},{set(t,k,v){r.revoke();mark(1);t[k]=v;return true}});const result=r.proxy.x=7;return result`, expected: 7, steps: 1},
  {name: "target invariant", source: `const target=new Proxy({},{getOwnPropertyDescriptor(t,k){mark(2);return Reflect.getOwnPropertyDescriptor(t,k)}});const p=new Proxy(target,{set(){mark(1);return true}});return p.x=7`, expected: 7, steps: 2},
  {name: "receiver definition", source: `const p=new Proxy({},{getOwnPropertyDescriptor(t,k){mark(1);return Reflect.getOwnPropertyDescriptor(t,k)},defineProperty(t,k,d){mark(2);return Reflect.defineProperty(t,k,d)}});p.x=7;return p.x`, expected: 7, steps: 2},
  {name: "typed index conversion", source: `const o=new Uint8Array(1);o[0]={get valueOf(){delete this.valueOf;mark(1);return function(){mark(2);return 7}}};return o[0]`, expected: 7, steps: 2},
  {name: "array length conversions", source: `let calls=0;const a=[1,2,3];a.length={valueOf(){mark(++calls);return 1}};return [a,calls]`, expected: [[1],2], steps: 2},
  {name: "private compound accessors", source: `class C{get #x(){mark(1);return 3}set #x(v){mark(2);this.saved=v}set(){this.#x+=4}}const c=new C;c.set();return c.saved`, expected: 7, steps: 2},
  {name: "throw identity", source: `const error={};const o={set x(v){mark(1);throw error}};try{o.x=7}catch(e){return e===error}`, expected: true, steps: 1},
  {name: "frozen proxy target", source: `const p=new Proxy(Object.freeze({x:3}),{set(){mark(1);return true}});try{p.x=7}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "symbol assignment", source: `const symbol=Symbol();const key={[Symbol.toPrimitive](){mark(1);return symbol}};const o={};o[key]=7;return o[symbol]`, expected: 7, steps: 1},
  {name: "logical short circuit", source: `const o={get x(){mark(1);return 0},set x(v){throw "setter"}};return o.x&&=(()=>{throw "rhs"})()`, expected: 0, steps: 1},
  {name: "current-spec key conversion after RHS", source: `let x=0;const key={[Symbol.toPrimitive](){mark(1);x=1;return "x"}};const o={};o[key]=(x=2);return [x,o.x]`, expected: [1,2], steps: 1},
  {name: "deleted setter", source: `const o={set x(v){delete this.x;mark(1);this.saved=v}};const result=o.x=7;return [result,o.saved]`, expected: [7,7], steps: 1},
  {name: "computed key", source: `const key={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);return function(){mark(2);return "x"}}};const o={};o[key]=7;return o.x`, expected: 7, steps: 2},
  {name: "compound getter", source: `const o={get x(){delete this.x;mark(1);return 3}};o.x+=4;return o.x`, expected: 7, steps: 1},
  {name: "trap lookup", source: `const p=new Proxy({},{get set(){delete this.set;mark(1);return function(t,k,v){mark(2);t[k]=v;return true}}});p.x=7;return p.x`, expected: 7, steps: 2},
  {name: "completed RHS", source: `let reads=0;const o={set x(v){mark(1);this.saved=v}};function rhs(){reads++;return 7}o.x=rhs();return [o.saved,reads]`, expected: [7,1], steps: 1},
  {name: "logical getter and setter", source: `const o={get x(){mark(1);return 3},set x(v){mark(2);this.saved=v}};o.x&&=7;return o.saved`, expected: 7, steps: 2},
  {name: "super setter", source: `class B{set x(v){mark(1);this.saved=v}}class C extends B{set(){super.x=7}}const c=new C;c.set();return c.saved`, expected: 7, steps: 1},
  {name: "private setter", source: `class C{set #x(v){mark(1);this.saved=v}set(){this.#x=7}}const c=new C;c.set();return c.saved`, expected: 7, steps: 1}
])("retains assignment progress: $name", async ({source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated assignment prefix");
      if (index === step) entered.resolve();
    }, "re-issue")}});
    await Promise.race([entered.promise, execution.then(result => {
      throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`);
    })]);
    try {
      await execution.pause();
      snapshot = JSON.parse(await dump(execution));
    } finally {
      execution.resume();
      expect(await execution).toMatchObject({ok: true, returnValue: expected});
    }
    expect(await run(source, {snapshot, bindings: {mark: (index: number) => {
      if (index <= step) throw new Error("Repeated assignment prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("accounts for the assigned value retained during key conversion", async () => {
  const source = 'const key={toString(){mark();return "x"}};({})[key]="a".repeat(8000);return 7';
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try {
    await execution.pause();
    snapshot = JSON.parse(await dump(execution));
  } finally { execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: 7}); }
  const bindings = {mark: () => {throw new Error("Repeated key conversion");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: 7});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
