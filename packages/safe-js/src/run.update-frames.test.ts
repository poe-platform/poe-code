import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "removed conversion getter", source: `let x={get valueOf(){delete this.valueOf;mark(1);return ()=>{mark(2);return 3}}};return [x++,x]`, expected: [3,4], steps: 2},
  {name: "generator conversion", source: `function* gen(){mark(1);yield 1}const g=gen();g.valueOf=g.next;g.toString=function(){mark(2);return "3"};let x=g;return [x++,x,g.next().done]`, expected: [3,4,true], steps: 2},
  {name: "negative zero postfix", source: `let x={valueOf(){mark(1);return -0}};return [Object.is(x++,-0),x]`, expected: [true,1], steps: 1},
  {name: "Symbol refusal", source: `let x={valueOf(){mark(1);return Symbol()}};try{x++}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "revoked setter proxy", source: `const o={x:3};const p=Proxy.revocable(o,{set(t,k,v){p.revoke();mark(1);t[k]=v;return true}});return [p.proxy.x++,o.x]`, expected: [3,4], steps: 1},
  {name: "sloppy rejected write", source: `return Function("mark","const p=new Proxy({x:3},{set(){mark(1);return false}});return [p.x++,p.x]")(mark)`, expected: [3,3], steps: 1},
  {name: "captured with reference", source: `return Function("mark","const env={x:{valueOf(){delete env.x;mark(1);return 3}}};with(env){x++}return env.x")(mark)`, expected: 4, steps: 1},
  {name: "global setter after conversion", source: `let value={valueOf(){mark(1);return 3}};Object.defineProperty(globalThis,"x",{get(){return value},set(v){mark(2);value=v}});return [x++,value]`, expected: [3,4], steps: 2},
  {name: "identifier postfix conversion", source: `let x={valueOf(){mark(1);return "3"}};const old=x++;return [old,x]`, expected: [3,4], steps: 1},
  {name: "identifier prefix conversion", source: `let x={valueOf(){mark(1);return 3}};return [--x,x]`, expected: [2,2], steps: 1},
  {name: "changed identifier binding", source: `let x={valueOf(){x=99;mark(1);return 3}};return [x++,x]`, expected: [3,4], steps: 1},
  {name: "BigInt postfix", source: `let x={valueOf(){mark(1);return 3n}};const old=x--;return [String(old),String(x)]`, expected: ["3","2"], steps: 1},
  {name: "member getter", source: `const o={get x(){delete this.x;mark(1);return 3}};return [o.x++,o.x]`, expected: [3,4], steps: 1},
  {name: "member conversion and setter", source: `const o={get x(){return {valueOf(){mark(1);return 3}}},set x(v){mark(2);this.saved=v}};return [o.x++,o.saved]`, expected: [3,4], steps: 2},
  {name: "computed key", source: `const key={toString(){mark(1);return "x"}},o={x:3};return [++o[key],o.x]`, expected: [4,4], steps: 1},
  {name: "private getter and setter", source: `class C{get #x(){mark(1);return 3}set #x(v){mark(2);this.saved=v}f(){return this.#x++}}const c=new C();return [c.f(),c.saved]`, expected: [3,4], steps: 2},
  {name: "super getter and setter", source: `class B{get x(){mark(1);return 3}set x(v){mark(2);this.saved=v}}class C extends B{f(){return ++super.x}}const c=new C();return [c.f(),c.saved]`, expected: [4,4], steps: 2},
  {name: "async concise body", source: `let x={valueOf(){mark(1);return 3}};return [await (async()=>x++)(),x]`, expected: [3,4], steps: 1}
])("retains update progress: $name", async ({source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated update prefix");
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
      if (index <= step) throw new Error("Repeated update prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains an update operand after its target property changes", async () => {
  const source = `const o={x:{payload:"a".repeat(8000),valueOf(){o.x=null;mark();return 3}}};return [o.x++,o.x]`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try { await execution.pause(); snapshot = JSON.parse(await dump(execution)); }
  finally { execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: [3,4]}); }
  const bindings = {mark: () => {throw new Error("Repeated update conversion");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: [3,4]});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
