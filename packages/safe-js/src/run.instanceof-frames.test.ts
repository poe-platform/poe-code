import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "nested operators", source: `const inner={[Symbol.hasInstance](){mark(2);return true}};const outer={[Symbol.hasInstance](v){mark(1);return v instanceof inner}};return 3 instanceof outer`, expected: true, steps: 2},
  {name: "noncallable method", source: `const c={get [Symbol.hasInstance](){mark(1);return 3}};try{return 3 instanceof c}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "nonobject prototype", source: `const C=new Proxy(function(){},{get(t,k,r){if(k==='prototype'){mark(1);return 3}return Reflect.get(t,k,r)}});try{return {} instanceof C}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "removed prototype trap getter", source: `function C(){}const handler={get getPrototypeOf(){delete this.getPrototypeOf;mark(1);return ()=>{mark(2);return C.prototype}}};const v=new Proxy({},handler);return v instanceof C`, expected: true, steps: 2},
  {name: "revoked prototype proxy", source: `function C(){}const p=Proxy.revocable({},{getPrototypeOf(){p.revoke();mark(1);return C.prototype}});return p.proxy instanceof C`, expected: true, steps: 1},
  {name: "prototype invariant", source: `function C(){}const target=new Proxy(Object.create(C.prototype),{isExtensible(){mark(2);return false},getPrototypeOf(){mark(3);return C.prototype}});Object.preventExtensions(target);const v=new Proxy(target,{getPrototypeOf(){mark(1);return C.prototype}});return v instanceof C`, expected: true, steps: 3},
  {name: "bound target method getter", source: `function C(){}Object.defineProperty(C,Symbol.hasInstance,{configurable:true,get(){delete C[Symbol.hasInstance];mark(1);return ()=>{mark(2);return true}}});const B=C.bind(null);Object.defineProperty(B,Symbol.hasInstance,{value:undefined});return 3 instanceof B`, expected: true, steps: 2},
  {name: "undefined throw", source: `const c={[Symbol.hasInstance](){mark(1);throw undefined}};try{return 3 instanceof c}catch(e){return e===undefined}`, expected: true, steps: 1},
  {name: "removed method getter", source: `const c={get [Symbol.hasInstance](){delete this[Symbol.hasInstance];mark(1);return function(v){mark(2);return v===3}}};return 3 instanceof c`, expected: true, steps: 2},
  {name: "removed method", source: `const c={[Symbol.hasInstance](v){delete this[Symbol.hasInstance];mark(1);return v===3}};return 3 instanceof c`, expected: true, steps: 1},
  {name: "proxy method lookup", source: `const c=new Proxy({[Symbol.hasInstance](){mark(2);return true}},{get(t,k,r){mark(1);return Reflect.get(t,k,r)}});return 3 instanceof c`, expected: true, steps: 2},
  {name: "prototype lookup", source: `function C(){}const v=Object.create(C.prototype);const p=new Proxy(C,{get(t,k,r){if(k==='prototype')mark(1);return Reflect.get(t,k,r)}});return v instanceof p`, expected: true, steps: 1},
  {name: "prototype chain", source: `function C(){}const v=new Proxy({},{getPrototypeOf(){mark(1);return C.prototype}});return v instanceof C`, expected: true, steps: 1},
  {name: "successive prototypes", source: `function C(){}const parent=new Proxy({},{getPrototypeOf(){mark(2);return C.prototype}});const v=new Proxy({},{getPrototypeOf(){mark(1);return parent}});return v instanceof C`, expected: true, steps: 2},
  {name: "bound constructor target", source: `function C(){}Object.defineProperty(C,Symbol.hasInstance,{value(v){mark(1);return v===3}});const B=C.bind(null);Object.defineProperty(B,Symbol.hasInstance,{value:undefined});return 3 instanceof B`, expected: true, steps: 1},
  {name: "direct ordinary hasInstance", source: `function C(){}const v=new Proxy({},{getPrototypeOf(){mark(1);return C.prototype}});return Function.prototype[Symbol.hasInstance].call(C,v)`, expected: true, steps: 1},
  {name: "bound ordinary hasInstance", source: `function C(){}const v=new Proxy({},{getPrototypeOf(){mark(1);return C.prototype}});return Function.prototype[Symbol.hasInstance].bind(C)(v)`, expected: true, steps: 1},
  {name: "throwing method", source: `const c={[Symbol.hasInstance](){mark(1);throw new TypeError('stop')}};try{return 3 instanceof c}catch(e){return [e instanceof TypeError,e.message]}`, expected: [true,"stop"], steps: 1},
  {name: "generator method", source: `function* f(){mark(1);yield 1}const g=f();g[Symbol.hasInstance]=g.next;return 3 instanceof g`, expected: true, steps: 1},
  {name: "async concise expression", source: `const c={[Symbol.hasInstance](){mark(1);return true}};return await(async()=>3 instanceof c)()`, expected: true, steps: 1}
])("retains instanceof progress: $name", async ({source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated instanceof prefix");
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
      if (index <= step) throw new Error("Repeated instanceof prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains the original constructor prototype while traversing the instance", async () => {
  const source = `function C(){}C.prototype.payload='a'.repeat(8000);const v=new Proxy({},{getPrototypeOf(){C.prototype={};mark();return null}});return v instanceof C`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try { await execution.pause(); snapshot = JSON.parse(await dump(execution)); }
  finally { execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: false}); }
  const bindings = {mark: () => {throw new Error("Repeated prototype lookup");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: false});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
