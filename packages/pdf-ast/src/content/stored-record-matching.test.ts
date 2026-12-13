import { expect, it } from "vitest";
import type { PdfPixelStorage } from "../ast.js";
import { storedRecordMatches, writeStoredRecord } from "./stored-record.js";

it("scans a resident dictionary entry without suspending for each skipped field", async () => {
  const bytes = new Uint8Array(4096);
  const storage: PdfPixelStorage = {
    allocate() { return 0; },
    async read(at, length) { return bytes.subarray(at, at + length); },
    async write(at, value) { bytes.set(value, at); }
  };
  await writeStoredRecord(storage, { key: { decoded: "Font" }, value: Array.from({ length: 40 }, (_, i) => ({
    kind: "number", value: i, raw: String(i), span: { start: i, end: i + 1 }
  })) }, 123);
  let pending = true, turns = 0;
  function count() { if (pending) { turns++; queueMicrotask(count); } }
  queueMicrotask(count);
  try {
    expect(await storedRecordMatches(storage, 0, ["key", "decoded"], "Font")).toEqual({ matched: true, next: 123 });
  } finally { pending = false; }
  expect(turns).toBeLessThan(32);
});

it.each([0, 5000])("matches exact strings while validating skipped fields (padding=%i)", async padding => {
  const bytes = new Uint8Array(16384);
  const storage: PdfPixelStorage = {
    allocate() { return 0; },
    async read(at, length) { return bytes.subarray(at, at + length); },
    async write(at, value) { bytes.set(value, at); }
  };
  const input = { padding: new Uint8Array(padding), key: { decoded: "Font\ud800" }, kind: "glyph",
    skipped: [null, false, true, 0, 1, -2147483648, -0, NaN, Infinity, { storage }],
    empty: "", array: ["Font\ud800"], own: { ["__proto__"]: "outline", constructor: "path" } };
  await writeStoredRecord(storage, input, 123);
  for (const [path, value, matched] of [
    [["key", "decoded"], "Font\ud800", true], [["key", "decoded"], "Font\ud801", false],
    [["kind"], "glyph", true], [["empty"], "", true], [["array", "0"], "Font\ud800", false],
    [["own", "__proto__"], "outline", true], [["own", "constructor"], "path", true],
    [["missing"], "", false], [["key"], "Font\ud800", false], [[], "glyph", false]
  ] as const) expect(await storedRecordMatches(storage, 0, path, value)).toEqual({ matched, next: 123 });
});

it("keeps the last matching property when capture keys repeat", async () => {
  const bytes = new Uint8Array(4096);
  let end = 0;
  const storage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async read(at, length) { return bytes.subarray(at, at + length); },
    async write(at, value) { bytes.set(value, at); }
  };
  const first = await writeStoredRecord(storage, { kind: "glyph" });
  const second = await writeStoredRecord(storage, { kind: "path" });
  const view = new DataView(bytes.buffer), length = view.getFloat64(first + 8, true), secondLength = view.getFloat64(second + 8, true);
  // Join the two object bodies, retaining one opening tag and one terminator.
  bytes.copyWithin(first + 16 + length - 1, second + 17, second + 16 + secondLength);
  view.setFloat64(first + 8, length + secondLength - 2, true);
  expect((await storedRecordMatches(storage, first, ["kind"], "glyph")).matched).toBe(false);
  expect((await storedRecordMatches(storage, first, ["kind"], "path")).matched).toBe(true);
});

it.each([false, true])("observes cancellation after a borrowed record read (truncated=%s)", async truncated => {
  const bytes = new Uint8Array(4096), controller = new AbortController(), failure = new Error("cancelled lookup");
  const storage: PdfPixelStorage = {
    allocate() { return 0; },
    async read(at, length) {
      if (at === 16) controller.abort(failure);
      return bytes.subarray(at, at + length - (truncated && at === 16 ? 1 : 0));
    },
    async write(at, value) { bytes.set(value, at); }
  };
  await writeStoredRecord(storage, { kind: "glyph" });
  await expect(storedRecordMatches(storage, 0, ["kind"], "glyph", controller.signal)).rejects.toBe(failure);
});
