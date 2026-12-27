import {expect, it} from "vitest";
import {declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "computed key", source: `const o={x:7};const key={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);return function(){mark(2);return "x"}}};return [delete o[key],Object.hasOwn(o,"x")]`, expected: [true,false], steps: 2},
  {name: "trap lookup", source: `const p=new Proxy({x:7},{get deleteProperty(){delete this.deleteProperty;mark(1);return function(t,k){mark(2);return Reflect.deleteProperty(t,k)}}});return [delete p.x,Object.hasOwn(p,"x")]`, expected: [true,false], steps: 2},
  {name: "optional deletion", source: `const p=new Proxy({x:7},{deleteProperty(t,k){mark(1);return Reflect.deleteProperty(t,k)}});return delete p?.x`, expected: true, steps: 1},
  {name: "invariant reads", source: `const target=new Proxy({x:7},{getOwnPropertyDescriptor(t,k){mark(2);return Reflect.getOwnPropertyDescriptor(t,k)},isExtensible(t){mark(3);return Reflect.isExtensible(t)}});const p=new Proxy(target,{deleteProperty(){mark(1);return true}});return delete p.x`, expected: true, steps: 3},
  {name: "protected property", source: `const p=new Proxy(Object.freeze({x:7}),{deleteProperty(){mark(1);return true}});try{return delete p.x}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "strict refusal", source: `const p=new Proxy({x:7},{deleteProperty(){mark(1);return false}});try{return delete p.x}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "revoked during trap", source: `const r=Proxy.revocable({x:7},{deleteProperty(t,k){r.revoke();mark(1);return Reflect.deleteProperty(t,k)}});return delete r.proxy.x`, expected: true, steps: 1},
  {name: "completed reference", source: `let reads=0;const p=new Proxy({x:7},{deleteProperty(t,k){mark(1);return Reflect.deleteProperty(t,k)}});function base(){reads++;return p}function key(){reads++;return "x"}return [delete base()[key()],reads]`, expected: [true,2], steps: 1},
  {name: "nested key read", source: `const o={x:7};const key={get x(){delete this.x;mark(1);return {[Symbol.toPrimitive](){mark(2);return "x"}}}};return [delete o[key.x],Object.hasOwn(o,"x")]`, expected: [true,false], steps: 2},
  {name: "symbol key", source: `const symbol=Symbol("x");const o={[symbol]:7};const key={[Symbol.toPrimitive](){mark(1);return symbol}};return [delete o[key],Object.hasOwn(o,symbol)]`, expected: [true,false], steps: 1},
  {name: "primitive property", source: `const key={[Symbol.toPrimitive](){mark(1);return "0"}};try{return delete "a"[key]}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "sloppy refusal", source: `const p=new Proxy({x:7},{deleteProperty(){mark(1);return false}});return Function("p","return delete p.x")(p)`, expected: false, steps: 1},
  {name: "throw identity", source: `const error={};const p=new Proxy({},{deleteProperty(){mark(1);throw error}});try{delete p.x}catch(e){return e===error}`, expected: true, steps: 1}
])("retains deletion progress: $name", async ({source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated deletion prefix");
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
      if (index <= step) throw new Error("Repeated deletion prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});
