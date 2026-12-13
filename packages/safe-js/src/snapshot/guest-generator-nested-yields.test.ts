import { expect, it } from "vitest";
import { interpret } from "../interp/interpreter.js";
import { Budget } from "../interp/budget.js";
import { createBuiltinBindings } from "../interp/globals.js";
import { isSandboxPromise } from "../interp/values.js";
import { parseModule } from "../parse/parser.js";
import { restore } from "./restore.js";
import { serialize } from "./serialize.js";

// Recorded with Node.js v26.15.0; keep undefined iterator values as JS data.
const bodies = [
  // Symbol conversion fails before operator dispatch; retain both suspension paths.
  ...["**", "**="].map(operation => ({
    body: `const trace=[];let left={valueOf(){trace.push('left');return Symbol()}};
       try{left ${operation} (yield 1,{valueOf(){trace.push('right');throw new Error('wrong error')}})}
       catch(error){return [error.name,trace]}`,
    expected: [{ value: ["TypeError", ["left"]], done: true }]
  })),
  { body: "return (yield) ? yield : yield",
    expected: [ { value: undefined, done: false }, { value: 5, done: true } ] },
  { body: "return false ? yield : yield",
    expected: [ { value: 4, done: true } ] },
  { body: "return true ? (false ? yield : yield) : yield",
    expected: [ { value: 4, done: true } ] },
  // Retain one completed-state restore for each sync/async generator.
  { body: "yield (yield 1);return 9",
    expected: [ { value: 4, done: false }, { value: 9, done: true }, { value: undefined, done: true } ] },
  { body: "yield* (yield 1,[2,3]);return 9",
    expected: [ { value: 2, done: false }, { value: 3, done: false }, { value: 9, done: true } ] },
  { body: "yield (yield (yield 1));return 9",
    expected: [ { value: 4, done: false }, { value: 5, done: false }, { value: 9, done: true } ] },
  { body: "yield* (yield 1,yield 2,[3,4]);return 9",
    expected: [ { value: 2, done: false }, { value: 3, done: false }, { value: 4, done: false }, { value: 9, done: true } ] },
  { body: "yield* [(yield 1),2];return 9",
    expected: [ { value: 4, done: false }, { value: 2, done: false }, { value: 9, done: true } ] },
  { body: "let count=0;function input(){count++;return 2}yield (input()+(yield 1));return count",
    expected: [ { value: 6, done: false }, { value: 1, done: true } ] },
  { body: "let count=0;function input(){count++;return [2,3]}yield* (yield 1,input());return count",
    expected: [ { value: 2, done: false }, { value: 3, done: false }, { value: 1, done: true } ] },
  { body: "try{yield (yield 1)}finally{yield 2}return 9",
    expected: [ { value: 4, done: false }, { value: 2, done: false }, { value: 9, done: true } ] }
];

it.each([...bodies.map(entry => ({ ...entry, operation: "next" })),
  ...[
    { operation: "throw", expected: [ { value: 4, done: false }, { value: 0, done: false }, { value: 9, done: true } ] },
    { operation: "return", expected: [ { value: 0, done: false }, { value: 4, done: true } ] }
  ].map(entry => ({ ...entry,
    body: "let count=0;function input(){count++;return [2,3]}try{yield* (yield 1,input())}catch(error){yield error}finally{yield count}return 9"
  }))].flatMap(entry => [false, true].map(async => ({ ...entry, async }))))(
  "resumes suspension inside yield arguments: $body (async=$async, operation=$operation)", async ({ body, async, operation, expected }) => {
    const source = `{${async ? "async " : ""}function* values(){${body}}const iterator=values();await iterator.next();return iterator}`;
    const ast = parseModule(source);
    const budget = new Budget();
    const globals = createBuiltinBindings({ budget });
    const original = await interpret(ast.body[0], { budget, bindings: { Symbol: globals.Symbol, Error: globals.Error } });
    if (!original.ok) throw new Error(original.error.message);
    let iterator = original.returnValue;
    for (const [index, expectedResult] of expected.entries()) {
      const sent = index + 4;
      const wire = serialize({ source, currentAstNodeId: ast.body[0].nodeId!,
        scopeChain: [{ id: "external", bindings: { iterator } }],
        callStack: [], pendingPromises: [], moduleBindings: {} });
      const restored = restore(JSON.parse(JSON.stringify(wire)), { source });
      const binding = restored.currentScope.lookup("iterator");
      if (!binding.found) throw new Error("Missing iterator");
      iterator = binding.value;
      const method = sent === 4 ? operation : "next";
      const next = await interpret(parseModule(`{return iterator.${method}(${sent})}`).body[0], {
        budget: restored.budget, bindings: { iterator }
      });
      if (!next.ok) throw new Error(next.error.message);
      const actual = isSandboxPromise(next.returnValue) ? await next.returnValue.promise : next.returnValue;
      expect(actual).toEqual(expectedResult);
    }
  }
);
