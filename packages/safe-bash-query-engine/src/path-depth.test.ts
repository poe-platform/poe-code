import assert from "node:assert/strict";
import { test } from "node:test";
import { Interpreter } from "./interpreter.js";
import { Budget, resolveJqLimits, type Json } from "./limits.js";
import { parse } from "./parser.js";

// Recorded jq 1.8.2 results; no reference executable is needed by the tests.
for (const operation of ["getpath", "delpaths"]) {
  for (const [length, expected] of [[10000, null], [10001, "Path too deep"], [10002, "Path too deep"]] as const) {
    test(`${operation} checks ${length} path components before traversing null`, async () => {
      const budget = new Budget(resolveJqLimits(), new AbortController().signal);
      const interpreter = new Interpreter(budget, new Map());
      const path = `[range(${length}) | 0]`;
      const filter = `try ${operation}(${operation === "delpaths" ? `[${path}]` : path}) catch .`;
      const results: Json[] = [];
      for await (const value of interpreter.run(parse(filter, new Map(), budget), null)) results.push(value);
      assert.deepEqual(results, [expected]);
    });
  }
}

for (const operation of ["getpath", "delpaths"]) {
  const filter = `try ${operation}(${operation === "delpaths" ? "[[range(10001) | 0]]" : "[range(10001) | 0]"}) catch .`;
  test(`${operation} cannot catch caller resource exhaustion`, async () => {
    const budget = new Budget(resolveJqLimits({ maxCollectionSize: 10000 }), new AbortController().signal);
    const interpreter = new Interpreter(budget, new Map());
    await assert.rejects(async () => {
      for await (const value of interpreter.run(parse(filter, new Map(), budget), null)) void value;
    }, { message: "maxCollectionSize limit exceeded" });
  });
  test(`${operation} cannot catch cancellation`, async () => {
    const controller = new AbortController();
    const budget = new Budget(resolveJqLimits(), controller.signal);
    const interpreter = new Interpreter(budget, new Map());
    const ast = parse(filter, new Map(), budget);
    const reason = new Error("cancelled");
    controller.abort(reason);
    await assert.rejects(async () => {
      for await (const value of interpreter.run(ast, null)) void value;
    }, error => error === reason);
  });
}
