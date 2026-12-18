import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCommandOutput } from "./template.js";

const signal = new AbortController().signal;

test("JSON projection stops reading fields and rows when output fills", async (t) => {
  const read = t.mock.fn(() => "abcdef");
  const data = Array.from({ length: 8 }, () => ({ get x() { return read(); } }));
  const stringify = t.mock.method(JSON, "stringify");
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  await assert.rejects(formatCommandOutput({ data, availableFields: ["x"], jsonFlag: "x", maxOutputBytes: 20, signal }), /output byte limit/);
  assert.equal(read.mock.callCount(), 1);
  assert.ok(stringify.mock.calls.every(call => typeof call.arguments[0] === "string"));
  assert.equal(encode.mock.callCount(), 0);
});

test("nested template ranges stop before reading the full expansion", async (t) => {
  const read = t.mock.fn(() => "é");
  const data = { items: Array.from({ length: 4 }, () => ({ get x() { return read(); } })) };
  await assert.rejects(formatCommandOutput({ data, templateFlag: '{{range .items}}{{range $.items}}{{.x}}{{end}}{{end}}', maxOutputBytes: 7, signal }), /output byte limit/);
  assert.equal(read.mock.callCount(), 4);
});

for (const [name, data, templateFlag, expected] of [
  ["JSON UTF-8 and escapes", { x: 'é😀\n"\\\ud800' }, undefined, JSON.stringify({ x: 'é😀\n"\\\ud800' }, null, 2) + "\n"],
  ["template UTF-8", { x: "é😀" }, "{{.x}}", "é😀\n"],
  ["template existing newline", {}, "é\\n", "é\n"],
  ["template tables", ["é", "😀"], '{{range .}}{{tablerow . "x"}}{{end}}{{tablerender}}', "é\tx\n😀\tx\n"],
] as const) {
  test(`${name} admits the exact byte boundary`, async () => {
    const options = { data, jsonFlag: "", templateFlag, signal };
    assert.equal(await formatCommandOutput({ ...options, maxOutputBytes: Buffer.byteLength(expected) }), expected);
    await assert.rejects(formatCommandOutput({ ...options, maxOutputBytes: Buffer.byteLength(expected) - 1 }), /output byte limit/);
  });
}

for (const templateFlag of [undefined, "{{.x}}", "{{json .}}", '{{printf "%1000s" .x}}', '{{join "," .items}}']) {
  test(`pre-aborted formatting never reads input: ${templateFlag}`, async (t) => {
    const read = t.mock.fn(() => "abcdef");
    const controller = new AbortController();
    controller.abort(new Error("cancel rendering"));
    await assert.rejects(formatCommandOutput({ data: { get x() { return read(); } }, jsonFlag: "", templateFlag, signal: controller.signal }), /cancel rendering/);
    assert.equal(read.mock.callCount(), 0);
  });
}

test("expanding templates yield to cancellation, including empty output", async (t) => {
  const read = t.mock.fn(() => []);
  const controller = new AbortController();
  const data = Array.from({ length: 4000 }, () => ({ get items() { return read(); } }));
  const timer = setImmediate(() => controller.abort(new Error("cancel rendering")));
  try {
    await assert.rejects(formatCommandOutput({ data, templateFlag: '{{range .}}{{range .items}}{{end}}{{end}}', signal: controller.signal }), /cancel rendering/);
    assert.ok(read.mock.callCount() < data.length);
  } finally { clearImmediate(timer); }
});

test("printf rejects before allocating padding", async (t) => {
  const repeat = t.mock.method(String.prototype, "repeat");
  await assert.rejects(formatCommandOutput({ data: {}, templateFlag: '{{printf "%100000s" "x"}}', maxOutputBytes: 20, signal }), /output byte limit/);
  assert.ok(repeat.mock.calls.every(call => call.arguments[0] <= 20));
});

for (const [name, data] of [
  // eslint-disable-next-line no-sparse-arrays -- Match native JSON array-hole behavior.
  ["omitted fields and array holes", { omitted: undefined, array: [undefined, , NaN, Infinity, -0, false, null] }],
  ["toJSON", { date: new Date("2024-01-01T00:00:00Z"), value: { toJSON(key: string) { return { key }; } } }],
  ["key order and shared objects", { "2": "two", "1": "one", z: {}, a: {} }],
  ["undefined root", undefined],
] as const) {
  test(`JSON retains ${name} semantics`, async () => {
    const expected = `${JSON.stringify(data, null, 2)}\n`;
    assert.equal(await formatCommandOutput({ data, jsonFlag: "", signal, maxOutputBytes: Buffer.byteLength(expected) }), expected);
  });
}

test("JSON yields during a long string and stops on cancellation", async () => {
  const controller = new AbortController();
  const timer = setImmediate(() => controller.abort(new Error("cancel JSON")));
  try {
    await assert.rejects(formatCommandOutput({ data: "x".repeat(16000), jsonFlag: "", signal: controller.signal }), /cancel JSON/);
  } finally { clearImmediate(timer); }
});

for (const templateFlag of ['{{join "" (pluck "x" .)}}', '{{range .}}{{tablerow .x}}{{end}}', '{{json .}}', '{{print .}}', '{{printf "%v" .}}']) {
  test(`helper stops before reading all values: ${templateFlag}`, async (t) => {
    const read = t.mock.fn(() => "abcdef");
    const data = Array.from({ length: 8 }, () => ({ get x() { return read(); } }));
    await assert.rejects(formatCommandOutput({ data, templateFlag, signal, maxOutputBytes: 20 }), /output byte limit/);
    assert.ok(read.mock.callCount() > 0 && read.mock.callCount() < data.length);
  });
}

for (const [templateFlag, expected] of [
  ['{{"Straße" | upper}}', "STRASSE\n"],
  ['{{"ΟΣ" | lower}}', "ος\n"],
  ['{{printf "%.1s" "😀ab"}}', "😀\n"],
  ['{{printf "%q" "é\\n"}}', '"é\\n"\n'],
  ['{{"\\ud83d"}}{{"\\ude00"}}', "😀\n"],
  ['before  \\n {{- "é" -}}  after', "beforeéafter\n"],
  ['{{timefmt "January January" "2024-09-01T00:00:00Z"}}', "September September\n"],
] as const) {
  test(`helper admits exact bytes: ${templateFlag}`, async () => {
    const options = { data: {}, templateFlag, signal };
    assert.equal(await formatCommandOutput({ ...options, maxOutputBytes: Buffer.byteLength(expected) }), expected);
    await assert.rejects(formatCommandOutput({ ...options, maxOutputBytes: Buffer.byteLength(expected) - 1 }), /output byte limit/);
  });
}
