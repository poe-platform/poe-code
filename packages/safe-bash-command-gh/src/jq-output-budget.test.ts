import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createYqQuerySession } from "safe-bash-query-engine";
import { evaluateJqExpression } from "./template.js";

type Session = ReturnType<typeof createYqQuerySession>;
type Value = Parameters<Session["run"]>[0];

async function observeSession(t: TestContext, values: Value[]) {
  const session = createYqQuerySession({ signal: new AbortController().signal });
  const prototype = Object.getPrototypeOf(session) as Session;
  const work = Object.getPrototypeOf(session.ownedWork) as Session["ownedWork"];
  await session.close();
  const yielded = t.mock.fn();
  const finalized = t.mock.fn();
  const run = t.mock.method(prototype, "run", async function* () {
    try {
      for (const value of values) {
        yielded(value);
        yield value;
      }
    } finally {
      finalized();
    }
  });
  const close = t.mock.method(prototype, "close");
  const stringify = t.mock.method(work, "stringifyJson");
  return { yielded, finalized, run, close, stringify };
}

for (const { name, values, output } of [
  { name: "strings", values: ["abcd", "ef"], output: "abcd\nef\n" },
  { name: "objects", values: [{ a: 1 }, { b: 2 }], output: '{"a":1}\n{"b":2}\n' },
  { name: "mixed values", values: ["x", { a: 1 }, null, false, 42], output: 'x\n{"a":1}\n\nfalse\n42\n' },
  { name: "nulls", values: [null, null], output: "\n\n" },
  { name: "UTF-8", values: ["é", "😀", { x: "界" }], output: 'é\n😀\n{"x":"界"}\n' },
  { name: "raw UTF-8 strings", values: ["é", "😀"], output: "é\n😀\n" },
  { name: "empty strings", values: ["", ""], output: "\n\n" },
]) {
  test(`jq admits ${name} including all newlines at the exact byte limit`, async (t) => {
    const spies = await observeSession(t, values);
    const limit = Buffer.byteLength(output);
    const actual = await evaluateJqExpression(null, ".", new AbortController().signal, limit);
    assert.equal(actual, output);
    assert.ok(Buffer.byteLength(actual) <= limit);
    assert.equal(spies.yielded.mock.callCount(), values.length);
    assert.equal(spies.finalized.mock.callCount(), 1);
    assert.equal(spies.close.mock.callCount(), 1);
  });

  test(`jq stops at the first overflowing ${name} result`, async (t) => {
    const spies = await observeSession(t, [...values, "unread", "unread"]);
    await assert.rejects(evaluateJqExpression(null, ".", new AbortController().signal, Buffer.byteLength(output) - 1));
    assert.equal(spies.yielded.mock.callCount(), values.length);
    assert.equal(spies.finalized.mock.callCount(), 1);
    assert.equal(spies.close.mock.callCount(), 1);
  });
}

test("jq rejects the first string when its newline cannot fit", async (t) => {
  const spies = await observeSession(t, ["abcd", "abcd", "abcd", "abcd", "abcd"]);
  await assert.rejects(evaluateJqExpression(null, ".", new AbortController().signal, 4));
  assert.equal(spies.yielded.mock.callCount(), 1);
  assert.equal(spies.finalized.mock.callCount(), 1);
  assert.equal(spies.close.mock.callCount(), 1);
});

test("jq passes only the remaining bytes, excluding the newline, to serialization", async (t) => {
  const spies = await observeSession(t, ["x", { a: 1 }, { b: 2 }]);
  assert.equal(await evaluateJqExpression(null, ".", new AbortController().signal, 18), 'x\n{"a":1}\n{"b":2}\n');
  assert.deepEqual(spies.stringify.mock.calls.map(call => call.arguments[1].maxBytes), [15, 7]);
});

test("jq accepts an empty producer with a zero budget", async (t) => {
  const spies = await observeSession(t, []);
  assert.equal(await evaluateJqExpression(null, ".", new AbortController().signal, 0), "");
  assert.equal(spies.close.mock.callCount(), 1);
});

test("jq closes a session when compilation fails", async (t) => {
  const spies = await observeSession(t, []);
  await assert.rejects(evaluateJqExpression(null, "[", new AbortController().signal));
  assert.equal(spies.run.mock.callCount(), 0);
  assert.equal(spies.close.mock.callCount(), 1);
});

test("jq finalizes the producer and closes on serialization failure", async (t) => {
  const spies = await observeSession(t, [{ a: 1 }, "unread"]);
  const failure = new Error("serialization failed");
  spies.stringify.mock.mockImplementation(async () => { throw failure; });
  await assert.rejects(evaluateJqExpression(null, ".", new AbortController().signal), error => error === failure);
  assert.equal(spies.yielded.mock.callCount(), 1);
  assert.equal(spies.finalized.mock.callCount(), 1);
  assert.equal(spies.close.mock.callCount(), 1);
});

test("jq observes cancellation before retaining a yielded string", async (t) => {
  const spies = await observeSession(t, ["x", "unread"]);
  const controller = new AbortController();
  const failure = new Error("cancelled");
  spies.yielded.mock.mockImplementation(() => { controller.abort(failure); });
  await assert.rejects(evaluateJqExpression(null, ".", controller.signal), error => error === failure);
  assert.equal(spies.yielded.mock.callCount(), 1);
  assert.equal(spies.finalized.mock.callCount(), 1);
  assert.equal(spies.close.mock.callCount(), 1);
});
