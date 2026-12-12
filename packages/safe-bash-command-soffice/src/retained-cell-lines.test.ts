import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { retainCellLines } from "./retained-cell-lines.js";

for (const [fontFamily, size, ascent, pitch] of [
  ["Helvetica", 9, 8.45, 10.35], ["Helvetica", 12, 11.25, 13.8],
  ["Helvetica", 18, 16.9, 20.7], ["Courier", 12, 10, 13.6],
  ["Helvetica", 24, 22.55, 27.6], ["Helvetica", 36, 33.8, 41.4],
  ["Times-Roman", 12, 11.2, 13.8], ["Courier", 24, 20, 27.2]
] as const) for (const separator of [" ", "\n"]) {
  it(`keeps ${fontFamily} ${size}pt Writer cell pitch across ${separator === " " ? "wrapped" : "explicit"} lines`, async () => {
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
    const text = Array(10).fill("HH").join(separator);
    try {
      const lines = await retainCellLines(storage, (async function* () { yield new TextEncoder().encode(text); })(),
        (async function* () { yield {start: 0, length: text.length, size, fontFamily, bold: false, italic: false}; })(), size * 1.5, signal, "writer");
      assert.equal(lines.count, 9);
      for (let index = 0; index <= lines.count; index++) {
        assert.ok(Math.abs(Number(await lines.baselines.get(BigInt(index))) / 1000 - ascent - index * pitch) < 0.002);
        if (index < lines.count) assert.equal(await lines.starts.get(BigInt(index)), BigInt((index + 1) * 3));
      }
      assert.ok(Math.abs(lines.height - pitch * 10) < 0.002);
    } finally { await storage.close(); await fs.destroy(); }
  });
}

for (const text of ["HH\n\nHH", "\nHH", "HH\n"]) {
  it(`retains authored Writer font metrics for blank lines in ${JSON.stringify(text)}`, async () => {
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
    try {
      const lines = await retainCellLines(storage, (async function* () { yield new TextEncoder().encode(text); })(),
        (async function* () { yield {start: 0, length: text.length, size: 18, fontFamily: "Helvetica" as const, bold: false, italic: false}; })(), 200, signal, "writer");
      const count = text.split("\n").length;
      assert.equal(lines.count + 1, count);
      for (let index = 0; index < count; index++)
        assert.ok(Math.abs(Number(await lines.baselines.get(BigInt(index))) / 1000 - 16.9 - index * 20.7) < 0.002);
      assert.ok(Math.abs(lines.height - count * 20.7) < 0.002);
    } finally { await storage.close(); await fs.destroy(); }
  });
}

it("keeps maximum ascent and descent from different Writer fonts when a larger word wraps", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  try {
    const lines = await retainCellLines(storage, (async function* () { yield new TextEncoder().encode("AB CD"); })(),
      (async function* () {
        yield {start: 0, length: 1, size: 24, fontFamily: "Helvetica" as const, bold: false, italic: false};
        yield {start: 1, length: 2, size: 24, fontFamily: "Courier" as const, bold: false, italic: false};
        yield {start: 3, length: 2, size: 36, fontFamily: "Helvetica" as const, bold: false, italic: false};
      })(), 70, signal, "writer");
    assert.equal(lines.count, 1);
    assert.equal(await lines.starts.get(0n), 3n);
    assert.ok(Math.abs(Number(await lines.baselines.get(0n)) / 1000 - 22.55) < 0.002);
    // First line: Arial ascent 22.55 + Courier descent 7.2 = 29.75pt.
    assert.ok(Math.abs(Number(await lines.baselines.get(1n)) / 1000 - 63.55) < 0.002);
    assert.ok(Math.abs(lines.height - 71.15) < 0.002);
  } finally { await storage.close(); await fs.destroy(); }
});
