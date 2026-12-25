import assert from "node:assert/strict";
import { test } from "node:test";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createYqQuerySession } from "./query-core.js";
import { Interpreter } from "./interpreter.js";
import { parse } from "./parser.js";
import { Budget, JqLimitError, resolveJqLimits, type Json } from "./limits.js";

// jq 1.8.2 jq.test:1569; expectations are recorded, never run a native reference.
const whitespace = "\u0009\u000a\u000b\u000c\u000d\u0020\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000";

for (const name of ["trim", "ltrim", "rtrim"]) {
  for (const [input, expected] of [
    ["  hello world  ", name === "trim" ? "hello world" : name === "ltrim" ? "hello world  " : "  hello world"],
    ["", ""], [" \t\n\r\v\f", ""],
    ["\u00a0\u2003😀 a\u2028", name === "trim" ? "😀 a" : name === "ltrim" ? "😀 a\u2028" : "\u00a0\u2003😀 a"],
    ["\u200bhello\u200b", "\u200bhello\u200b"],
    ["hello world", "hello world"],
    [whitespace + "abc" + whitespace, name === "trim" ? "abc" : name === "ltrim" ? "abc" + whitespace : whitespace + "abc"],
    [whitespace, ""],
    ["\u0085\u00a0\u2000😀\u0085inside\u2000\u00a0\u0085", name === "trim" ? "😀\u0085inside" : name === "ltrim" ? "😀\u0085inside\u2000\u00a0\u0085" : "\u0085\u00a0\u2000😀\u0085inside"],
    ["\ufeff\u0085abc\u0085\ufeff", "\ufeff\u0085abc\u0085\ufeff"],
    ["\u0085\ufeffabc\ufeff\u0085", name === "trim" ? "\ufeffabc\ufeff" : name === "ltrim" ? "\ufeffabc\ufeff\u0085" : "\u0085\ufeffabc\ufeff"],
    ["\u001c\u180e\u200babc\u200b\u180e\u001c", "\u001c\u180e\u200babc\u200b\u180e\u001c"],
  ]) test(`${name} handles ${JSON.stringify(input)}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(name);
      const values = [];
      for await (const value of session.run(input!)) values.push(value);
      assert.deepEqual(values, [expected]);
    } finally { await session.close(); }
  });

  for (const input of [null, 42, [], {}]) test(`${name} rejects ${JSON.stringify(input)}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(name);
      await assert.rejects(session.run(input).next(), { message: "trim input must be a string" });
    } finally { await session.close(); }
  });

  test(`${name} accounts for scanned whitespace`, async () => {
    const budget = new Budget(resolveJqLimits({ maxSteps: 100 }), new AbortController().signal);
    const ast = parse(`try ${name} catch "caught"`, new Map(), budget);
    await assert.rejects(new Interpreter(budget, new Map()).run(ast, "\u0085".repeat(1000)).next(), JqLimitError);
  });

  test(`${name} cancels while scanning Unicode whitespace`, async () => {
    const controller = new AbortController();
    const budget = new Budget(resolveJqLimits(), controller.signal);
    const ast = parse(name, new Map(), budget);
    const reason = new Error("cancel whitespace scan");
    registerYieldCheckpoint(controller.signal, () => { controller.abort(reason); });
    await assert.rejects(new Interpreter(budget, new Map()).run(ast, "\u0085".repeat(10000)).next(), reason);
    assert.ok(budget.currentSteps < 10000);
  });
}

// Recorded jq 1.8.2 expectations, including jq.test:1575.
for (const input of [123, null, false, [], {}]) {
  test(`trim family rejects ${JSON.stringify(input)}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const ast = parse("try trim catch ., try ltrim catch ., try rtrim catch .", new Map(), budget);
    const output: Json[] = [];
    for await (const value of new Interpreter(budget, new Map()).run(ast, input)) output.push(value);
    assert.deepEqual(output, Array(3).fill("trim input must be a string"));
  });
}
