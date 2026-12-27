import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "completed operand call", source: `function operand(){mark(1);return {valueOf(){mark(2);return 3}}}return -operand()`, expected: -3, steps: 2},
  {name: "nested conversion", source: `return -{valueOf(){mark(1);return +{valueOf(){mark(2);return 3}}}}`, expected: -3, steps: 2},
  {name: "generator conversion", source: `function* gen(){mark(1);yield 1}const g=gen();g.valueOf=g.next;g.toString=function(){mark(2);return "3"};return [-g,g.next().done]`, expected: [-3,true], steps: 2},
  {name: "async function body", source: `return await (async()=>-{valueOf(){mark(1);return 3}})()`, expected: -3, steps: 1},
  {name: "async binary body", source: `return await (async()=>2+{valueOf(){mark(1);return 3}})()`, expected: 5, steps: 1},
  {name: "async compound body", source: `let x=2;return await (async()=>x+={valueOf(){mark(1);return 3}})()`, expected: 5, steps: 1},
  {name: "negative zero", source: `return Object.is(-{valueOf(){mark(1);return 0}},-0)`, expected: true, steps: 1},
  {name: "BigInt negation", source: `return String(-{valueOf(){mark(1);return 3n}})`, expected: "-3", steps: 1},
  {name: "revoked conversion proxy", source: `const p=Proxy.revocable({},{get(t,key){if(key===Symbol.toPrimitive){p.revoke();mark(1);return ()=>3}}});return -p.proxy`, expected: -3, steps: 1},
  {name: "unary plus", source: `return +{valueOf(){mark(1);return "3"}}`, expected: 3, steps: 1},
  {name: "unary minus", source: `return -{valueOf(){mark(1);return 3}}`, expected: -3, steps: 1},
  {name: "bitwise complement", source: `return ~{valueOf(){mark(1);return 3}}`, expected: -4, steps: 1},
  {name: "removed conversion getter", source: `const o={get valueOf(){delete this.valueOf;mark(1);return ()=>{mark(2);return 3}}};return -o`, expected: -3, steps: 2},
  {name: "ordinary fallback", source: `return +{valueOf(){mark(1);return {}},toString(){mark(2);return "3"}}`, expected: 3, steps: 2},
  {name: "exotic conversion", source: `return -{[Symbol.toPrimitive](hint){mark(1);if(hint!=="number")throw hint;return 3}}`, expected: -3, steps: 1},
  {name: "BigInt complement", source: `return String(~{valueOf(){mark(1);return 3n}})`, expected: "-4", steps: 1},
  {name: "BigInt unary plus refusal", source: `try{return +{valueOf(){mark(1);return 3n}}}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "Symbol refusal", source: `try{return -{valueOf(){mark(1);return Symbol()}}}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "abrupt conversion", source: `try{return ~{valueOf(){mark(1);throw undefined}}}catch(e){return e===undefined}`, expected: true, steps: 1}
])("retains unary conversion progress: $name", async ({source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated unary conversion prefix");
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
      if (index <= step) throw new Error("Repeated unary conversion prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains the unary operand while its conversion drops the last binding", async () => {
  const source = `let value={payload:"a".repeat(8000),valueOf(){value=null;mark();return 3}};return -value`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try { await execution.pause(); snapshot = JSON.parse(await dump(execution)); }
  finally { execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: -3}); }
  const bindings = {mark: () => {throw new Error("Repeated unary conversion");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: -3});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
