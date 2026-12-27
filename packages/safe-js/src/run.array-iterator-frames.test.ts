import {expect, it} from "vitest";
import {declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  ...[
  {method: "values", steps: 3, expected: 7},
  {method: "entries", steps: 3, expected: [0, 7]},
  {method: "keys", steps: 2, expected: 0},
  ].map(({method, steps, expected}) => ({name: method, steps, expected, source:
    `const a={get length(){mark(1);return {valueOf(){mark(2);return 1;}}},get 0(){mark(3);return 7;}};
     const it=Array.prototype.${method}.call(a);return it.next().value;`})),
  {name: "reentrant length getter", steps: 1, expected: [10, 20], source:
    `let it;const a={get length(){Object.defineProperty(a,"length",{value:2});it.next();mark(1);return 2;},0:10,1:20};
     it=Array.prototype.values.call(a);return [it.next().value,it.next().value];`},
  {name: "reentrant exhaustion during element read", steps: 1, expected: [7, true], source:
    `let it;const a={length:1,get 0(){a.length=0;it.next();mark(1);return 7;}};
     it=Array.prototype.values.call(a);return [it.next().value,it.next().done];`},
  {name: "throwing element advances once", steps: 1, expected: [true, 9], source:
    `const error={};const a={length:2,get 0(){mark(1);throw error;},1:9};const it=Array.prototype.values.call(a);
     let caught;try{it.next();}catch(e){caught=e===error;}return [caught,it.next().value];`},
])("retains Array iterator progress: $name", async ({source, steps, expected}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated iterator prefix");
      if (index === step) entered.resolve();
    }, "re-issue")}});
    await Promise.race([entered.promise, execution.then(() => { throw new Error("Missing iterator checkpoint"); })]);
    try {
      await execution.pause();
      snapshot = JSON.parse(await dump(execution));
    } finally {
      execution.resume();
      expect(await execution).toMatchObject({ok: true, returnValue: expected});
    }
    expect(await run(source, {snapshot, bindings: {mark: (index: number) => {
      if (index <= step) throw new Error("Repeated iterator prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});
