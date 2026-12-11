import { expect, it } from "vitest";
import { gzipSync, gunzipSync } from "node:zlib";
import { stripWasmDebug, stripCsvkitWasmDebug } from "./strip-wasm-debug.mjs";

const executable = Buffer.from("0061736d010000000105016000017f0302010007070103616e7300000a06010400412a0b", "hex");
const custom = (name: string, value: string) => {
  const bytes = Buffer.from(name);
  const payload = Buffer.concat([Buffer.from([bytes.length]), bytes, Buffer.from(value)]);
  const length = payload.length < 128 ? [payload.length] : [(payload.length & 127) | 128, payload.length >> 7];
  return Buffer.concat([Buffer.from([0, ...length]), payload]);
};

it("removes only DWARF custom sections and preserves executable results and other metadata", () => {
  const metadata = custom("producers", "Ruby toolchain");
  const original = Buffer.concat([executable, custom(".debug_info", "x".repeat(300)), metadata, custom(".debug_line", "source locations")]);
  const result = stripWasmDebug(original);
  expect(result).toEqual(Buffer.concat([executable, metadata]));
  for (const bytes of [original, result]) {
    const module = new WebAssembly.Module(bytes);
    expect((new WebAssembly.Instance(module).exports.ans as () => number)()).toBe(42);
    expect(WebAssembly.Module.customSections(module, "producers")).toHaveLength(1);
  }
});

it("leaves modules without DWARF untouched", () => {
  expect(stripWasmDebug(executable)).toBe(executable);
});

it("rejects truncated sections rather than writing a damaged binary", () => {
  const original = Buffer.concat([executable, custom(".debug_info", "debug")]);
  expect(() => stripWasmDebug(original.subarray(0, -1))).toThrow();
  expect(() => stripWasmDebug(Buffer.from("not wasm"))).toThrow();
});

it("strips embedded CSVkit WASM while preserving serialized worker code and other compressed resources", () => {
  const original = Buffer.concat([executable, custom(".debug_info", "debugger data")]);
  const encoded = gzipSync(original).toString("base64");
  const resource = gzipSync(Buffer.from("Python standard library")).toString("base64");
  const worker = `const resource = ${JSON.stringify(resource)}; const module = decode(${JSON.stringify(encoded)});`;
  const outer = `export const source = ${JSON.stringify(worker)};\n`;
  const updated = stripCsvkitWasmDebug(outer);
  const decoded = JSON.parse(updated.slice("export const source = ".length, -2));
  const start = decoded.indexOf("decode(") + "decode(".length;
  const payload = JSON.parse(decoded.slice(start, -2));
  expect(gunzipSync(Buffer.from(payload, "base64"))).toEqual(executable);
  expect(decoded.replace(JSON.stringify(payload), JSON.stringify(encoded))).toBe(worker);
  expect(stripCsvkitWasmDebug(updated)).toBe(updated);
});
