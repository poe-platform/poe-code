import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "binary generator conversion method", source: `function* gen(){mark(1);yield 3}const g=gen();g.valueOf=g.next;g.toString=function(){mark(2);return "3"};return [g-1,g.next().done]`, expected: [2,true], steps: 2},
  {name: "member generator conversion method", source: `function* gen(){mark(1);yield 3}const g=gen();g.valueOf=g.next;g.toString=function(){mark(2);return "3"};const o={x:g};o.x-=1;return [o.x,g.next().done]`, expected: [2,true], steps: 2},
  {name: "direct generator conversion method", source: `function* gen(){mark(1);yield 3}const g=gen();g.valueOf=g.next;g.toString=function(){mark(2);return "3"};let x=g;x-=1;return [x,g.next().done]`, expected: [2,true], steps: 2},
  {name: "generator conversion method", source: `function* gen(){mark(1);yield 3}const g=gen();let x={valueOf:g.next.bind(g),toString(){mark(2);return "3"}};x-=1;return [x,g.next().done]`, expected: [2,true], steps: 2},
  {name: "super compound setter", source: `class B{get x(){return 3}set x(v){mark(2);this.saved=v}}class C extends B{f(){super.x+={valueOf(){mark(1);return 4}}}}const c=new C();c.f();return c.saved`, expected: 7, steps: 2},
  {name: "captured with reference", source: `return Function("mark","const env={x:{valueOf(){delete env.x;mark(1);return 3}}};with(env){x+=4}return env.x")(mark)`, expected: 7, steps: 1},
  {name: "captured member key", source: `const key={toString(){return "x"}},o={x:3};o[key]+={valueOf(){key.toString=()=>"y";mark(1);return 4}};return [o.x,o.y]`, expected: [7,undefined], steps: 1},
  {name: "BigInt mismatch", source: `let x={valueOf(){mark(1);return 3n}};try{x*={valueOf(){mark(2);return 4}}}catch(e){return e instanceof TypeError}`, expected: true, steps: 2},
  {name: "shift conversion", source: `let x={valueOf(){mark(1);return 32}};x>>={valueOf(){mark(2);return 2}};return x`, expected: 8, steps: 2},
  {name: "left Symbol ordering", source: `let x={valueOf(){mark(1);return Symbol()}};try{x-={valueOf(){throw "unexpected"}}}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "identifier binding changed during conversion", source: `let x={valueOf(){x=99;mark(1);return 3}};x+=4;return x`, expected: 7, steps: 1},
  {name: "identifier RHS conversion", source: `let x=3;x+={valueOf(){mark(1);return 4}};return x`, expected: 7, steps: 1},
  {name: "member reference through all phases", source: `const key={toString(){mark(1);return "x"}};const o={get x(){delete this.x;mark(2);return {valueOf(){mark(4);return 3}}}};function rhs(){mark(3);return {valueOf(){mark(5);return 4}}}return o[key]+=rhs()`, expected: 7, steps: 5},
  {name: "setter after conversions", source: `const o={get x(){return {valueOf(){mark(1);return 3}}},set x(v){mark(3);this.saved=v}};const value=o.x+={valueOf(){mark(2);return 4}};return [value,o.saved]`, expected: [7,7], steps: 3},
  {name: "conversion getter", source: `let x={get valueOf(){delete this.valueOf;mark(1);return ()=>{mark(2);return 3}}};x*=4;return x`, expected: 12, steps: 2},
  {name: "private compound setter", source: `class C{get #x(){return 3}set #x(v){mark(2);this.saved=v}set(){this.#x+={valueOf(){mark(1);return 4}}}}const c=new C();c.set();return c.saved`, expected: 7, steps: 2},
  {name: "BigInt arithmetic", source: `let x={valueOf(){mark(1);return 3n}};x**={valueOf(){mark(2);return 4n}};return String(x)`, expected: "81", steps: 2},
  {name: "abrupt conversion", source: `let x={valueOf(){mark(1);throw undefined}};try{x+=4}catch(e){return e===undefined}`, expected: true, steps: 1}
])("retains compound conversion progress: $name", async ({source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated compound conversion prefix");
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
      if (index <= step) throw new Error("Repeated compound conversion prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("preserves the allocation budget while converting the right operand", async () => {
  const source = 'function f(){const temporary="b".repeat(3000);throw "done"}try{return "a".repeat(2000)+{valueOf:f}}catch(e){return e}';
  const budget = new Budget({dataSize: 6000});
  expect(await run(source, {budget})).toMatchObject({ok: true, returnValue: "done"});
  expect([...budget.retainedValues()]).toEqual([]);
});

it.each(["x+='a'.repeat(8000)", "({x}).x+='a'.repeat(8000)", "x+'a'.repeat(8000)"])("retains the right operand while converting the left: %s", async expression => {
  const source = `let x={valueOf(){const temporary='b'.repeat(8000);throw 'done'}};try{${expression}}catch(e){return e}`;
  await expect(run(source, {budget: new Budget({dataSize: 12000})})).rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});

it("accounts for the completed compound conversion while its RHS converts", async () => {
  const source = 'let x={valueOf(){return "a".repeat(8000)}};x+={valueOf(){mark();return ""}};return x.length';
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try {
    await execution.pause();
    snapshot = JSON.parse(await dump(execution));
  } finally { execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: 8000}); }
  const bindings = {mark: () => {throw new Error("Repeated compound conversion");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: 8000});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
