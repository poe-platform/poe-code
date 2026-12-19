import assert from "node:assert/strict";
import { it } from "node:test";
import { deflateSync } from "node:zlib";
import { image2Ast } from "./containers/adapters.js";
import { MediaBudgetTracker } from "./types.js";

const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd000000147a5458745469746c650000789c73ce482c2a0100056f01f308e962520000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082", "hex");

it("exposes compressed PNG text on probe frames", () => {
  const result = image2Ast().probe(png, { showFrames: true });
  assert.deepEqual({ ...result.frames![0]!.tags }, { Title: "Chart" });
});

it("charges compressed PNG metadata to the memory limit", () => {
  assert.throws(() => image2Ast().probe(png, { showFrames: true, limits: { maxMemoryBytes: 64 } }), /maxMemoryBytes/);
});

it("checks the CPU budget while probing PNG metadata", () => {
  assert.throws(() => image2Ast().probe(png, { showFrames: true, limits: { maxCpuMs: -1 } }), /maxCpuMs/);
});

it("bounds highly compressed text before retaining the expanded value", () => {
  const payload = Buffer.concat([Buffer.from("Title\0\0"), deflateSync("x".repeat(1024 * 1024))]);
  const chunk = Buffer.alloc(payload.length + 12);
  chunk.writeUInt32BE(payload.length); chunk.write("zTXt", 4); payload.copy(chunk, 8);
  const bytes = Buffer.concat([png.subarray(0, 33), chunk, png.subarray(65)]);
  assert.throws(() => image2Ast().probe(bytes, { showFrames: true, limits: { maxMemoryBytes: 256 * 1024 } }), /maxMemoryBytes/);
});

it("avoids pixel decoding when probing PNG frames", () => {
  const bytes = Buffer.from(png);
  bytes.writeUInt32BE(100000, 16); bytes.writeUInt32BE(100000, 20);
  const Native = globalThis.Uint8Array;
  try {
    globalThis.Uint8Array = new Proxy(Native, { construct(target, args) {
      if (typeof args[0] === "number") assert.ok(args[0] <= 65536, "unexpected pixel allocation");
      return Reflect.construct(target, args);
    } });
    assert.equal(image2Ast().probe(bytes, { showFrames: true }).frames![0]!.width, 100000);
  } finally { globalThis.Uint8Array = Native; }
});

for (const [name, payload] of [
  ["unknown method", Buffer.from("Title\0\x01garbage")],
  ["truncated zlib", Buffer.from("5469746c650000789c73ce", "hex")],
  ["missing keyword", Buffer.from("\0\0garbage")]
] as const) {
  it(`ignores ${name} without losing frame dimensions or leaking decoder memory`, () => {
    const chunk = Buffer.alloc(payload.length + 12);
    chunk.writeUInt32BE(payload.length); chunk.write("zTXt", 4); payload.copy(chunk, 8);
    const bytes = Buffer.concat([png.subarray(0, 33), chunk, png.subarray(65)]);
    const budget = new MediaBudgetTracker();
    const frame = image2Ast().probe(bytes, { showFrames: true, budget }).frames![0]!;
    assert.equal(frame.tags, undefined);
    assert.equal(frame.width, 2);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
}

it("retains Latin-1 text, empty values, and literal object-property names", () => {
  const chunks = ([
    ["Title", Buffer.from([0x80, 0xe9]), true],
    ["empty", Buffer.alloc(0), true],
    ["__proto__", Buffer.from("literal"), false]
  ] as const).map(([key, value, compressed]) => {
    const payload = Buffer.concat([Buffer.from(`${key}\0`),
      ...(compressed ? [Buffer.of(0), deflateSync(value)] : [value])]);
    const chunk = Buffer.alloc(payload.length + 12);
    chunk.writeUInt32BE(payload.length); chunk.write(compressed ? "zTXt" : "tEXt", 4); payload.copy(chunk, 8);
    return chunk;
  });
  const bytes = Buffer.concat([png.subarray(0, 33), ...chunks, png.subarray(65)]);
  const budget = new MediaBudgetTracker();
  const tags = image2Ast().probe(bytes, { showFrames: true, budget }).frames![0]!.tags!;
  assert.deepEqual(Object.entries(tags), [["Title", "\x80é"], ["empty", ""], ["__proto__", "literal"]]);
  assert.equal(budget.getStats().currentMemoryBytes, Object.entries(tags).reduce((n, [key, value]) => n + (key.length + value.length) * 2 + 64, 0));
  assert.equal(image2Ast().probe(bytes, { limits: { maxMemoryBytes: 1 } }).frames, undefined);
});
