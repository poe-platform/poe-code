import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "var reference retained through deletion", source: `return Function("mark",${JSON.stringify("let n=0;const target={x:3};const p=new Proxy(target,{has(t,k){if(k==='x')mark(++n);return Reflect.has(t,k)},get(t,k,r){if(k===Symbol.unscopables)mark(++n);return Reflect.get(t,k,r)},set(t,k,v){if(k==='x')mark(++n);t[k]=v;return true}});with(p){var x=(mark(++n),delete target.x)}return [target.x,x]")})(mark)`, expected: [true,undefined], steps: 5},
  {name: "var lexical reference retained through property creation", source: `return Function("mark",${JSON.stringify("let n=0;const target={};const p=new Proxy(target,{has(t,k){if(k==='x')mark(++n);return Reflect.has(t,k)}});with(p){var x=(target.x=9,mark(++n),10)}return [target.x,x]")})(mark)`, expected: [9,10], steps: 2},
  {name: "var reference in suspended generator", source: `const g=Function(${JSON.stringify("return function*(){const o={x:1};with(o){var x=(yield 0,delete o.x,yield 1,true)}return [o.x,x]}")})();const iterator=g();iterator.next();mark(1);iterator.next();mark(2);return iterator.next().value`, expected: [true,undefined], steps: 2},
  {name: "var reference in suspended async generator", source: `const g=Function(${JSON.stringify("return async function*(){const o={x:1};with(o){var x=(yield 0,delete o.x,yield 1,true)}return [o.x,x]}")})();const iterator=g();await iterator.next();mark(1);await iterator.next();mark(2);return (await iterator.next()).value`, expected: [true,undefined], steps: 2},
  {name: "global data replaced by getter", source: `globalThis.x=1;const before=x;Object.defineProperty(globalThis,'x',{get(){mark(1);return 2},configurable:true});return [before,x]`, expected: [1,2], steps: 1},
  {name: "own data removed before inherited getter", source: `return Function("mark",${JSON.stringify("const proto={get x(){mark(1);return 2}};const o=Object.create(proto);o.x=1;Object.defineProperty(o,'x',{value:1,configurable:true});with(o){const before=x;delete o.x;return [before,x]}")})(mark)`, expected: [1,2], steps: 1},
  {name: "generator getter", source: `return Function("mark",${JSON.stringify("function* gen(){mark(1);yield 3}const g=gen();Object.defineProperty(g,'x',{get:g.next});with(g){return x.value}")})(mark)`, expected: 3, steps: 1},
  {name: "generator setter", source: `return Function("mark",${JSON.stringify("function* gen(){mark(1);yield 3}const g=gen();Object.defineProperty(g,'x',{set:g.next});with(g){x=7}return g.next().done")})(mark)`, expected: true, steps: 1},
  {name: "mutated lookup prototype", source: `return Function("mark",${JSON.stringify("let n=0;const proto=new Proxy({x:3},{has(t,k){if(k==='x'){Object.setPrototypeOf(o,null);mark(++n)}return Reflect.has(t,k)}});const o=Object.create(proto);with(o){return typeof x}")})(mark)`, expected: "undefined", steps: 1},
  {name: "has trap getter", source: `return Function("mark",${JSON.stringify("let n=0;const p=new Proxy({x:3},{get has(){mark(++n);return Reflect.has}});with(p){return x}")})(mark)`, expected: 3, steps: 2},
  {name: "false has invariant", source: `return Function("mark",${JSON.stringify("const target=new Proxy({x:3},{getOwnPropertyDescriptor(t,k){mark(2);return Reflect.getOwnPropertyDescriptor(t,k)}});const p=new Proxy(target,{has(){mark(1);return false}});const x=7;with(p){return x}")})(mark)`, expected: 7, steps: 2},
  {name: "with property removed after resolution", source: `return Function("mark",${JSON.stringify("let n=0;const p=new Proxy({x:3},{has(t,k){if(k==='x'){if(++n===2)delete t.x;mark(n);return true}return Reflect.has(t,k)}});with(p){return x}")})(mark)`, expected: undefined, steps: 2},
  {name: "sloppy deletion", source: `return Function("mark",${JSON.stringify("let n=0;const p=new Proxy({x:3},{has(t,k){if(k==='x')mark(++n);return Reflect.has(t,k)},deleteProperty(t,k){mark(++n);return Reflect.deleteProperty(t,k)}});with(p){return [delete x,'x' in p]}")})(mark)`, expected: [true,false], steps: 2},
  {name: "blocked outer binding", source: `return Function("mark",${JSON.stringify("const x=7;const o={x:3,[Symbol.unscopables]:{get x(){mark(1);return true}}};with(o){return x}")})(mark)`, expected: 7, steps: 1},
  {name: "outer with lookup", source: `return Function("mark",${JSON.stringify("const a={x:7,get [Symbol.unscopables](){mark(2);return {x:false}}};const b={x:3,[Symbol.unscopables]:{get x(){mark(1);return true}}};with(a){with(b){return x}}")})(mark)`, expected: 7, steps: 2},
  {name: "with compound write checks", source: `return Function("mark",${JSON.stringify("let n=0;const p=new Proxy({x:3},{has(t,k){if(k==='x')mark(++n);return Reflect.has(t,k)},set(t,k,v){mark(++n);t[k]=v;return true}});with(p){x+=4}return p.x")})(mark)`, expected: 7, steps: 4},
  {name: "with update write checks", source: `return Function("mark",${JSON.stringify("let n=0;const p=new Proxy({x:3},{has(t,k){if(k==='x')mark(++n);return Reflect.has(t,k)},set(t,k,v){mark(++n);t[k]=v;return true}});let old;with(p){old=x++}return [old,p.x]")})(mark)`, expected: [3,4], steps: 4},
  {name: "with assignment lookup before RHS", source: `return Function("mark",${JSON.stringify("let n=0,calls=0;const p=new Proxy({x:3},{has(t,k){if(k==='x')mark(++n);return Reflect.has(t,k)},set(t,k,v){mark(++n);t[k]=v;return true}});with(p){x=++calls}return [p.x,calls]")})(mark)`, expected: [1,1], steps: 3},
  {name: "async concise identifier", source: `Object.defineProperty(globalThis,"x",{get(){mark(1);return 3}});return await(async()=>x)()`, expected: 3, steps: 1},
  {name: "async concise typeof", source: `Object.defineProperty(globalThis,"x",{get(){mark(1);return 3}});return await(async()=>typeof x)()`, expected: "number", steps: 1},
  {name: "throwing global getter", source: `Object.defineProperty(globalThis,"x",{get(){mark(1);throw new TypeError("stop")}});try{return x}catch(e){return [e instanceof TypeError,e.message]}`, expected: [true,"stop"], steps: 1},
  {name: "throwing global setter", source: `Object.defineProperty(globalThis,"x",{set(v){mark(1);throw new TypeError("stop")}});try{x=3}catch(e){return [e instanceof TypeError,e.message]}`, expected: [true,"stop"], steps: 1},
  {name: "logical assignment getter and setter", source: `let value=0;Object.defineProperty(globalThis,"x",{get(){mark(1);return value},set(v){mark(2);value=v}});x||=4;return value`, expected: 4, steps: 2},
  {name: "logical assignment short circuit", source: `Object.defineProperty(globalThis,"x",{get(){mark(1);return 3},set(){throw 1}});return x||=4`, expected: 3, steps: 1},
  {name: "global getter", source: `Object.defineProperty(globalThis,"x",{configurable:true,get(){delete globalThis.x;mark(1);return 3}});return x`, expected: 3, steps: 1},
  {name: "typeof global getter", source: `Object.defineProperty(globalThis,"x",{get(){mark(1);return 3}});return typeof x`, expected: "number", steps: 1},
  {name: "global setter", source: `Object.defineProperty(globalThis,"x",{set(v){mark(1);globalThis.saved=v}});x=3;return saved`, expected: 3, steps: 1},
  {name: "completed assignment RHS", source: `let calls=0;Object.defineProperty(globalThis,"x",{set(v){mark(1);globalThis.saved=v}});x=++calls;return [saved,calls]`, expected: [1,1], steps: 1},
  {name: "compound global accessors", source: `let value=3;Object.defineProperty(globalThis,"x",{get(){mark(1);return value},set(v){mark(2);value=v}});x+=4;return value`, expected: 7, steps: 2},
  {name: "update global accessors", source: `let value=3;Object.defineProperty(globalThis,"x",{get(){mark(1);return value},set(v){mark(2);value=v}});return [x++,value]`, expected: [3,4], steps: 2},
  {name: "with getter and call receiver", source: `return Function("mark",${JSON.stringify("const o={get f(){mark(1);return function(){return this===o}}};with(o){return f()}")})(mark)`, expected: true, steps: 1},
  {name: "with has trap", source: `return Function("mark",${JSON.stringify("let n=0;const p=new Proxy({x:3},{has(t,k){if(k==='x')mark(++n);return Reflect.has(t,k)}});with(p){return x}")})(mark)`, expected: 3, steps: 2},
  {name: "unscopables getter", source: `return Function("mark",${JSON.stringify("const o={x:3,get [Symbol.unscopables](){delete this[Symbol.unscopables];mark(1);return {x:false}}};with(o){return x}")})(mark)`, expected: 3, steps: 1},
  {name: "unscopables flag getter", source: `return Function("mark",${JSON.stringify("const o={x:3,[Symbol.unscopables]:{get x(){mark(1);return false}}};with(o){return x}")})(mark)`, expected: 3, steps: 1}
])("retains binding progress: $name", async ({source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated binding prefix");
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
      if (index <= step) throw new Error("Repeated binding prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains the unscopables object while its flag getter is suspended", async () => {
  const source = `return Function("mark", "const o={x:3,[Symbol.unscopables]:{payload:'a'.repeat(8000),get x(){delete o[Symbol.unscopables];mark();return false}}};with(o){return x}")(mark)`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try { await execution.pause(); snapshot = JSON.parse(await dump(execution)); }
  finally { execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: 3}); }
  const bindings = {mark: () => {throw new Error("Repeated binding lookup");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: 3});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
