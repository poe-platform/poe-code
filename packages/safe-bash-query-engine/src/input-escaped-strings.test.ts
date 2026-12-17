import assert from "node:assert/strict";
import { test } from "node:test";
import { jsonValues, parseJson, JqParseError } from "./input.js";
import { Budget, resolveJqLimits, type Json } from "./limits.js";
import { createYqQuerySession } from "./query-core.js";

for (const escape of ["\\n", "\\/", "\\u0061"]) {
  test(`jq length of 600000 ${escape} escapes`, async () => {
    const signal = new AbortController().signal;
    const budget = new Budget(resolveJqLimits(), signal);
    const session = createYqQuerySession({ signal });
    session.compileOnce("length");
    const results: string[] = [];
    try {
      const source = (async function* () { yield new TextEncoder().encode('"' + escape.repeat(600000) + '"'); })();
      for await (const value of jsonValues(source, budget)) {
        for await (const result of session.run(value)) {
          results.push(await session.ownedWork.stringifyJson(result, { pretty: false, maxBytes: 100, limitName: "maxValueBytes" }));
        }
      }
      assert.deepEqual(results, ["600000"]);
    } finally { await session.close(); }
  });
}

test("quoted batches reset between keys and values across escaped delimiters and unicode", async () => {
  const key = 'k\\"'.repeat(1025);
  const value = '\n/"\\😀é'.repeat(1025);
  const expected = [{ [key]: value, short: "ok", empty: "" }, "tail"];
  const input = JSON.stringify(expected).replaceAll("😀", "\\ud83d\\ude00");
  assert.deepEqual(JSON.parse(JSON.stringify(parseJson(input, new Budget(resolveJqLimits(), new AbortController().signal)))), expected);
  const bytes = new TextEncoder().encode(input);
  for (const size of [7, 1023, 4096, bytes.length]) {
    const actual: Json[] = [];
    const source = (async function* () {
      for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
    })();
    for await (const event of jsonValues(source, new Budget(resolveJqLimits(), new AbortController().signal), { stream: true })) actual.push(event);
    assert.deepEqual(actual, [[[0, key], value], [[0, "short"], "ok"], [[0, "empty"], ""], [[0, "empty"]], [[1], "tail"], [[1]]]);
  }
});

test("batched strings preserve malformed escape diagnostics", () => {
  for (const tail of ["\\q", "\\u12", "\\u12xz", "\\ud800", "\n"]) {
    const prefix = "\\n".repeat(2048);
    const input = '"' + prefix + tail + '"';
    let detail: string | undefined;
    try { parseJson('"' + tail + '"', new Budget(resolveJqLimits(), new AbortController().signal)); }
    catch (error) { assert.ok(error instanceof JqParseError); detail = error.detail; }
    assert.ok(detail);
    assert.throws(() => parseJson(input, new Budget(resolveJqLimits(), new AbortController().signal)), (error: unknown) => {
      assert.ok(error instanceof JqParseError);
      assert.equal(error.detail, detail);
      assert.equal(error.offset, input.length);
      assert.equal(error.line, tail === "\n" ? 2 : 1);
      assert.equal(error.column, tail === "\n" ? 1 : input.length);
      return true;
    });
  }
});

test("batched strings preserve exact finite budgets", () => {
  const input = '"' + "\\n".repeat(4096) + '"';
  const budget = new Budget(resolveJqLimits({ maxSteps: 1000000 }), new AbortController().signal);
  assert.equal(parseJson(input, budget), "\n".repeat(4096));
  for (const [limit, allowed] of [["maxSteps", budget.currentSteps], ["maxValueBytes", input.length]] as const) {
    assert.equal(parseJson(input, new Budget(resolveJqLimits({ [limit]: allowed }), new AbortController().signal)), "\n".repeat(4096));
    assert.throws(() => parseJson(input, new Budget(resolveJqLimits({ [limit]: allowed - 1 }), new AbortController().signal)), { message: `${limit} limit exceeded` });
  }
});

test("cancelling a pending escaped token preserves the reason and retires the source", async () => {
  const controller = new AbortController();
  const reason = new Error("stop escaped input");
  let retired = false;
  const source = (async function* () {
    try {
      yield new TextEncoder().encode('"' + "\\u0061".repeat(2048));
      controller.abort(reason);
      yield new TextEncoder().encode('"');
    } finally { retired = true; }
  })();
  await assert.rejects(async () => {
    for await (const value of jsonValues(source, new Budget(resolveJqLimits(), controller.signal))) void value;
  }, error => error === reason);
  assert.equal(retired, true);
});

test("quoted tokens finish at and around batch boundaries without leaking into the next value", () => {
  for (const length of [1023, 1024, 1025, 2048]) {
    const value = "x".repeat(length);
    const input = JSON.stringify([value, "", "next", { [value]: "ok" }]);
    assert.deepEqual(JSON.parse(JSON.stringify(parseJson(input, new Budget(resolveJqLimits(), new AbortController().signal)))), JSON.parse(input));
  }
});
