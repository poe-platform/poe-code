import assert from "node:assert/strict";
import test from "node:test";
import { chatJson } from "./chat-json.js";
import { validateJsonData } from "./json-data.js";
import { jsonValue } from "./json-value.js";

function sharedGraph(levels: number, arrays: boolean) {
  let enumerations = 0;
  let value: object = new Proxy({ v: "x" }, {
    ownKeys(target) {
      enumerations++;
      return Reflect.ownKeys(target);
    },
  });
  for (let level = 0; level < levels; level++) {
    value = arrays ? [value, value] : { a: value, b: value };
  }
  return { value, enumerations: () => enumerations };
}

for (const arrays of [false, true]) {
  test(`shared ${arrays ? "arrays" : "objects"} validate once and serialize every occurrence`, async () => {
    for (const levels of [0, 2, 4, 6]) {
      const data = sharedGraph(levels, arrays);
      validateJsonData(data.value, "Invalid JSON data");
      assert.equal(data.enumerations(), 1, `data validation at ${levels} levels`);

      const wire = sharedGraph(levels, arrays);
      const chunks = jsonValue(wire.value, new AbortController().signal);
      assert.equal(wire.enumerations(), 1, `wire preflight at ${levels} levels`);
      let output = "";
      const decoder = new TextDecoder();
      for await (const chunk of chunks) output += decoder.decode(chunk);
      assert.equal(wire.enumerations(), 1 + 2 ** levels);
      assert.equal(output, JSON.stringify(wire.value));
    }
  });
}

test("shared subtrees do not hide cycles or invalid data", () => {
  const shared = { valid: true };
  const cycle: Record<string, unknown> = { shared };
  cycle.self = cycle;
  const value = { a: shared, b: shared, cycle };
  assert.throws(() => validateJsonData(value, "Invalid JSON data"), /Invalid JSON data/);
  assert.throws(() => jsonValue(value, new AbortController().signal), /circular/);
  assert.throws(() => validateJsonData({ a: shared, b: shared, invalid: Infinity }, "Invalid JSON data"), /Invalid JSON data/);
});

test("shared serialization hooks retain their property keys", async () => {
  const shared = { toJSON(key: string) { return { key }; } };
  const value = { a: shared, b: shared };
  let output = "";
  const decoder = new TextDecoder();
  for await (const chunk of jsonValue(value, new AbortController().signal)) output += decoder.decode(chunk);
  assert.equal(output, JSON.stringify(value));
});

test("finite wire admission stops before expanding shared control output", async () => {
  const graph = sharedGraph(6, false);
  const body = chatJson({
    model: "fixture",
    prompt: { bytes: { [Symbol.asyncIterator](): AsyncIterator<Uint8Array> { return assert.fail("limited controls read prompt"); } }, async dispose() {} },
    attachments: [], options: { shared: graph.value }, signal: new AbortController().signal,
  }, 32);
  assert.equal(graph.enumerations(), 1);
  let bytes = 0;
  await assert.rejects(async () => {
    for await (const chunk of body) bytes += chunk.byteLength;
  }, /Provider request byte limit exceeded/);
  assert.ok(bytes <= 32);
  assert.equal(graph.enumerations(), 1, "budget stops before even the first emitted leaf");
});

test("shared output yields to cancellation before expansion finishes", async () => {
  const graph = sharedGraph(8, true);
  const controller = new AbortController();
  const chunks = jsonValue(graph.value, controller.signal);
  const timer = setTimeout(() => controller.abort(new Error("cancel shared output")), 0);
  try {
    await assert.rejects(async () => {
      for await (const chunk of chunks) assert.ok(chunk.byteLength > 0);
    }, /cancel shared output/);
    assert.ok(graph.enumerations() < 1 + 2 ** 8);
  } finally {
    clearTimeout(timer);
  }
});
