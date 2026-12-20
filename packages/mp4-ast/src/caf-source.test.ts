import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { cafAst } from "./containers/caf.js";
import { cafAlac } from "./caf-alac-fixture.js";
import { cafIma } from "./caf-ima-fixture.js";
import { MediaBudgetTracker } from "./types.js";

const header = Buffer.from("636166660001000064657363000000000000002040bf4000000000006c70636d000000000000000200000001000000010000001064617461000000000000000400000000", "hex");
function caf(length: number) {
  const bytes = Buffer.alloc(68 + length);
  header.copy(bytes);
  bytes.writeBigInt64BE(BigInt(length + 4), 56);
  bytes.fill(123, 68);
  return bytes;
}

for (const length of [0, 1, 34, 8193, 32768]) it(`probes ${length} CAF PCM bytes without reading samples`, async () => {
  const bytes = caf(length), ast = cafAst();
  let total = 0;
  const result = await ast.probeMetadata!({ size: bytes.length, async read(offset, length) {
    assert.ok(offset + length <= 68);
    const part = bytes.subarray(offset, offset + Math.min(3, length));
    total += part.length;
    return part;
  } });
  assert.deepEqual(result, ast.probe(bytes));
  assert.equal(total, 64);
});

for (const declared of [-1n, 100000n]) it(`bounds CAF data length ${declared} by EOF`, async () => {
  const bytes = caf(34), ast = cafAst();
  bytes.writeBigInt64BE(declared, 56);
  assert.deepEqual(await ast.probeMetadata!({ size: bytes.length, async read(offset, length) {
    assert.ok(offset + length <= 68);
    return bytes.subarray(offset, offset + length);
  } }), ast.probe(bytes));
});

const pakt = Buffer.alloc(36);
pakt.write("pakt"); pakt.writeBigInt64BE(24n, 4); pakt.writeBigInt64BE(9n, 12);
for (const before of [false, true]) it(`preserves fixed CAF packet-table duration, before=${before}`, async () => {
  const input = caf(34);
  const bytes = before ? Buffer.concat([input.subarray(0, 52), pakt, input.subarray(52)]) : Buffer.concat([input, pakt]);
  const ast = cafAst();
  assert.deepEqual(await ast.probeMetadata!({ size: bytes.length, async read(offset, length) {
    const start = before ? 104 : 68, end = start + 34;
    assert.ok(offset + length <= start || offset >= end);
    return bytes.subarray(offset, offset + length);
  } }), ast.probe(bytes));
});

for (const [name, bytes] of [
  ["ALAC", cafAlac], ["IMA", cafIma],
  ...["varyboth", "widevar", "no-var-table"].map(name => [name, readFileSync(new URL(`./fixtures/${name}.caf`, import.meta.url))] as const)
] as const) for (const seekable of [true, false]) for (const records of [true, false]) it(`retains ${name} packet handling, seekable=${seekable}, records=${records}`, async () => {
  const ast = cafAst(), options = { seekable, showPackets: records, showFrames: records };
  const source = { size: bytes.length, async read(offset: number, length: number) { return bytes.subarray(offset, offset + Math.min(7, length)); } };
  if (name === "no-var-table") {
    await assert.rejects(ast.probeMetadata!(source, options), /packet table/);
  } else assert.deepEqual(await ast.probeMetadata!(source, options), ast.probe(bytes, options));
});

for (const [limits, message] of [
  [{ maxInputBytes: 100 }, /maxInputBytes/],
  [{ maxMemoryBytes: 32 }, /maxMemoryBytes/],
  [{ maxDurationSeconds: 0.1 }, /maxDurationSeconds/]
] as const) it(`enforces CAF source ${Object.keys(limits)[0]}`, async () => {
  const bytes = caf(8192);
  const budget = new MediaBudgetTracker(limits);
  await assert.rejects(cafAst().probeMetadata!({ size: bytes.length, async read(offset, length) {
    return bytes.subarray(offset, offset + length);
  } }, { budget }), message);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("releases CAF read reservations after cancellation", async () => {
  const controller = new AbortController(), bytes = caf(8192), budget = new MediaBudgetTracker();
  await assert.rejects(cafAst().probeMetadata!({ size: bytes.length, async read(offset, length) {
    controller.abort();
    return bytes.subarray(offset, offset + length);
  } }, { signal: controller.signal, budget }), { name: "AbortError" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

for (const invalid of ["empty", "oversized"] as const) it(`rejects ${invalid} CAF source reads`, async () => {
  await assert.rejects(cafAst().probeMetadata!({ size: 100, async read(_offset, length) {
    return new Uint8Array(invalid === "empty" ? 0 : length + 1);
  } }), /CAF source/);
});
