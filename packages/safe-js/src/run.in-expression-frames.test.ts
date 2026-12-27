import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "computed key", source: `const key={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);return function(){mark(2);return "x"}}};return key in {x:7}`, expected: true, steps: 2},
  {name: "trap lookup", source: `const p=new Proxy({x:7},{get has(){delete this.has;mark(1);return function(t,k){mark(2);return Reflect.has(t,k)}}});return "x" in p`, expected: true, steps: 2},
  {name: "target invariants", source: `const target=new Proxy({x:7},{getOwnPropertyDescriptor(t,k){mark(2);return Reflect.getOwnPropertyDescriptor(t,k)},isExtensible(t){mark(3);return Reflect.isExtensible(t)}});const p=new Proxy(target,{has(){mark(1);return false}});return "x" in p`, expected: false, steps: 3},
  {name: "removed inherited Proxy", source: `const p=new Proxy({x:7},{has(t,k){Object.setPrototypeOf(o,null);mark(1);return Reflect.has(t,k)}});const o=Object.create(p);return "x" in o`, expected: true, steps: 1},
  {name: "revoked during trap", source: `const r=Proxy.revocable({x:7},{has(t,k){r.revoke();mark(1);return Reflect.has(t,k)}});return "x" in r.proxy`, expected: true, steps: 1},
  {name: "completed operands", source: `let reads=0;const p=new Proxy({x:7},{has(t,k){mark(1);return Reflect.has(t,k)}});function left(){reads++;return "x"}function right(){reads++;return p}return [left() in right(),reads]`, expected: [true,2], steps: 1},
  {name: "symbol key", source: `const symbol=Symbol("x");const key={[Symbol.toPrimitive](){mark(1);return symbol}};return key in {[symbol]:7}`, expected: true, steps: 1},
  {name: "throw identity", source: `const error={};const p=new Proxy({},{has(){mark(1);throw error}});try{return "x" in p}catch(e){return e===error}`, expected: true, steps: 1},
  {name: "protected target", source: `const p=new Proxy(Object.freeze({x:7}),{has(){mark(1);return false}});try{return "x" in p}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "nonextensible target", source: `const p=new Proxy(Object.preventExtensions({x:7}),{has(){mark(1);return false}});try{return "x" in p}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "key conversion mutates RHS", source: `let p={x:7};const key={[Symbol.toPrimitive](){p={};mark(1);return "x"}};return key in p`, expected: true, steps: 1},
  {name: "null trap fallback", source: `const target=new Proxy({x:7},{has(t,k){mark(2);return Reflect.has(t,k)}});const p=new Proxy(target,{get has(){delete this.has;mark(1);return null}});return "x" in p`, expected: true, steps: 2},
  {name: "nested binary operands", source: `const p=new Proxy({x:7},{has(t,k){mark(1);return Reflect.has(t,k)}});return 3+("x" in p)`, expected: 4, steps: 1},
  {name: "private brand", source: `class C{#x;static has(value){return #x in value()}}const instance=new C();return C.has(()=>{mark(1);return instance})`, expected: true, steps: 1},
  {name: "primitive RHS before key conversion", source: `const key={[Symbol.toPrimitive](){throw "converted"}};function rhs(){mark(1);return 0}try{return key in rhs()}catch(e){return e instanceof TypeError}`, expected: true, steps: 1}
])("retains in operator progress: $name", async ({source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated in operator prefix");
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
      if (index <= step) throw new Error("Repeated in operator prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("accounts for the retained right operand across a key-conversion checkpoint", async () => {
  const source = 'const key={toString(){mark();return "x"}};return key in {x:"a".repeat(8000)}';
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try {
    await execution.pause();
    snapshot = JSON.parse(await dump(execution));
  } finally { execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: true}); }
  const bindings = {mark: () => {throw new Error("Repeated key conversion");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: true});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
