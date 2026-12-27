import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "RHS call before conversion", source: `const l={valueOf(){mark(2);return 3}};function right(){mark(1);return 4}return l+right()`, expected: 7, steps: 2},
  {name: "native Date conversion", source: `const v=new Date(0);v.toString=()=>{mark(1);return "date"};return v+"!"`, expected: "date!", steps: 1},
  {name: "Proxy conversion lookup", source: `const v=new Proxy({},{get(t,k){if(k===Symbol.toPrimitive){mark(1);return undefined}if(k==="valueOf"){mark(2);return ()=>{mark(3);return 3}}}});return v+4`, expected: 7, steps: 3},
  {name: "revoked conversion Proxy", source: `const r=Proxy.revocable({},{get(){r.revoke();mark(1);return ()=>{mark(2);return 3}}});return r.proxy+4`, expected: 7, steps: 2},
  {name: "left Symbol failure ordering", source: `const l={valueOf(){mark(1);return Symbol()}},r={valueOf(){throw "unexpected"}};try{return l-r}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "BigInt mismatch ordering", source: `const l={valueOf(){mark(1);return 3n}},r={valueOf(){mark(2);return 4}};try{return l*r}catch(e){return e instanceof TypeError}`, expected: true, steps: 2},
  {name: "string addition", source: `const r={valueOf(){mark(1);return 3n}};return "x"+r`, expected: "x3", steps: 1},
  {name: "completed operand evaluation", source: `let evaluations=0;function l(){evaluations++;return 3}function r(){evaluations++;return{valueOf(){mark(1);return 4}}}return [l()+r(),evaluations]`, expected: [7,2], steps: 1},
  {name: "undefined conversion result", source: `const l={valueOf(){mark(1);return undefined}},r={valueOf(){mark(2);return 4}};return Number.isNaN(l+r)`, expected: true, steps: 2},
  {name: "bound conversion", source: `const v={valueOf:(function(){mark(1);return 3}).bind(null)};return v+4`, expected: 7, steps: 1},
  {name: "BigInt arithmetic", source: `const l={valueOf(){mark(1);return 3n}},r={valueOf(){mark(2);return 4n}};return String(l**r)`, expected: "81", steps: 2},
  {name: "left conversion", source: `const v={valueOf(){mark(1);return 3}};return v+4`, expected: 7, steps: 1},
  {name: "both operands", source: `let calls=0;const l={valueOf(){calls++;mark(1);return 3}},r={valueOf(){calls++;mark(2);return 4}};return [l+r,calls]`, expected: [7,2], steps: 2},
  {name: "removed conversion getter", source: `const l={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);return function(hint){mark(2);return hint==="default"?3:0}}};return l+4`, expected: 7, steps: 2},
  {name: "ordinary fallback", source: `const l={valueOf(){mark(1);return {}},get toString(){delete this.toString;mark(2);return function(){mark(3);return "3"}}};return l-1`, expected: 2, steps: 3},
  {name: "right comparison conversion", source: `const r={[Symbol.toPrimitive](hint){mark(1);return hint==="number"?4:0}};return 3<r`, expected: true, steps: 1},
  {name: "loose equality", source: `const r={[Symbol.toPrimitive](hint){mark(1);return hint==="default"?3:0}};return 3==r`, expected: true, steps: 1},
  {name: "throw identity", source: `const error={};const l={valueOf(){mark(1);throw error}};try{return l+4}catch(e){return e===error}`, expected: true, steps: 1},
  {name: "nested conversion", source: `const inner={valueOf(){mark(2);return 3}},outer={valueOf(){mark(1);return inner+1}};return outer+3`, expected: 7, steps: 2}
])("retains binary conversion progress: $name", async ({source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated binary conversion prefix");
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
      if (index <= step) throw new Error("Repeated binary conversion prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("accounts for a completed primitive conversion while converting the right operand", async () => {
  const source = 'const left={valueOf(){return "a".repeat(8000)}},right={valueOf(){mark();return ""}};return (left+right).length';
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try {
    await execution.pause();
    snapshot = JSON.parse(await dump(execution));
  } finally { execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: 8000}); }
  const bindings = {mark: () => {throw new Error("Repeated numeric conversion");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: 8000});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
