import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";
import { Interpreter } from "./interpreter.js";
import { parse } from "./parser.js";
import { Budget, JqLimitError, resolveJqLimits } from "./limits.js";

// Recorded with jq 1.8.2; no reference process runs in tests.
for (const [filter, expected] of [
  ["[\"fo\",\"foo\",\"barfoo\",\"foobarfoo\",\"foob\"] | [.[] | trimstr(\"foo\")]", "[\"fo\",\"\",\"bar\",\"bar\",\"b\"]\n"],
  ["[\"foofooXfoofoo\",\"fofoo\",\"\",\"foobar\",\"barfoo\",\"unchanged\"] | [.[] | trimstr(\"foo\")]", "[\"fooXfoo\",\"fo\",\"\",\"bar\",\"bar\",\"unchanged\"]\n"],
  ["\"foobarfoo\" | [trimstr((\"foo\",\"bar\",\"\",.))]", "[\"bar\",\"foobarfoo\",\"foobarfoo\",\"\"]\n"],
  ["\"😀é😀\" | [trimstr((\"😀\",\"é\"))]", "[\"é\",\"😀é😀\"]\n"],
  ["\"abc\" | [trimstr(empty)]", "[]\n"],
  ["\"foobarfoo\" | first(trimstr((\"foo\",error(\"unused\"))))", "\"bar\"\n"],
  ["\"foobarfoo\" | [try trimstr((\"foo\",error(\"tail\"))) catch .]", "[\"bar\",\"tail\"]\n"],
  ["[null,false,42,[],{}] | [.[] | try trimstr(\"foo\") catch .]", "[\"startswith() requires string inputs\",\"startswith() requires string inputs\",\"startswith() requires string inputs\",\"startswith() requires string inputs\",\"startswith() requires string inputs\"]\n"],
  ["\"foo\" | [(null,false,42,[],{}) as $p | try trimstr($p) catch .]", "[\"startswith() requires string inputs\",\"startswith() requires string inputs\",\"startswith() requires string inputs\",\"startswith() requires string inputs\",\"startswith() requires string inputs\"]\n"],
  ["\"ababa\" | trimstr(\"aba\")", "\"ba\"\n"],
  ["\"abc\" | trimstr(.[0:1])", "\"bc\"\n"],
  ["\"\" | [trimstr((\"\",\"foo\"))]", "[\"\",\"\"]\n"],
] as const) {
  test(`trimstr/1 (jq 1.8.2): ${filter}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(filter);
      let output = "";
      for await (const value of session.run(null)) {
        output += await session.ownedWork.stringifyJson(value, { pretty: false, maxBytes: 10000, limitName: "maxValueBytes" }) + "\n";
      }
      assert.equal(output, expected);
    } finally { await session.close(); }
  });
}

test("trimstr charges string comparisons and cannot catch budget exhaustion", async () => {
  const budget = new Budget(resolveJqLimits({ maxSteps: 100 }), new AbortController().signal);
  const ast = parse('try trimstr("x") catch "caught"', new Map(), budget);
  await assert.rejects(new Interpreter(budget, new Map()).run(ast, "x".repeat(1000)).next(), JqLimitError);
});

test("trimstr stops its argument generator on cancellation", async () => {
  const controller = new AbortController();
  const budget = new Budget(resolveJqLimits(), controller.signal);
  const ast = parse('trimstr(range(1000000) | "x")', new Map(), budget);
  const values = new Interpreter(budget, new Map()).run(ast, "xxx");
  assert.deepEqual(await values.next(), { value: "x", done: false });
  const reason = new Error("cancel trimstr");
  controller.abort(reason);
  await assert.rejects(values.next(), reason);
});
