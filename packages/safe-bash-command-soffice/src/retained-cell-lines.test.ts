import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { retainCellLines } from "./retained-cell-lines.js";

for (const [fontFamily, text, sourceFontFamily, twips] of [
  ["Times-Roman", "AV jolt Test", "Times New Roman", 1156],
  ["Times-Roman", "AV jolt Test", "tIMes new ROMAN", 1156],
  ["Times-Roman", "AV jolt Test", "Times-Roman", 1157],
  ["Times-Roman", "AV jolt Test", "Liberation Serif", 1157],
  ["Times-Roman", "AV jolt Test", undefined, 1157],
  ["Helvetica", "jjjjjjjjjjjjjjj", "Arial", 823],
  ["Helvetica", "jjjjjjjjjjjjjjj", "Helvetica", 823],
  ["Helvetica", "jjjjjjjjjjjjjjj", "lIBeration Sans", 823],
  ["Helvetica", "jjjjjjjjjjjjjjj", "Helvetica Neue", 822],
  ["Helvetica", "jjjjjjjjjjjjjjj", "Liberation Sans Unknown", 822],
  ["Helvetica", "jjjjjjjjjjjjjjj", undefined, 822]
] as const) it(`qualifies ODT cell measurement from authored ${sourceFontFamily ?? "default"} provenance`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  try {
    const lines = await retainCellLines(storage, (async function* () {for (const character of text) yield new TextEncoder().encode(character);})(),
      (async function* () {yield {start: 0, length: text.length, size: 12, bold: false, italic: true, fontFamily, sourceFontFamily};})(), 100, signal, "odt");
    assert.equal(lines.count, 0);
    assert.equal(Math.round(Number(await lines.widths.get(0n)) / 50_000), twips);
  } finally {await storage.close(); await fs.destroy();}
});

it("keeps selected physical alignment out of the cell wrapping budget", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  try {
    // Thirteen italic j's fit in 43.35pt with the selected hmtx advances,
    // but the existing generic wrap budget must still break before the last j.
    for (const mode of ["writer", "odt"] as const) {
      const lines = await retainCellLines(storage, (async function* () {yield new TextEncoder().encode("jjjjjjjjjjjjj");})(),
        (async function* () {yield {start: 0, length: 13, size: 12, bold: false, italic: true, fontFamily: "Times-Roman" as const, sourceFontFamily: "Times New Roman"};})(), 43.35, signal, mode);
      assert.equal(lines.count, 1);
      assert.equal(await lines.starts.get(0n), 12n);
    }
  } finally {await storage.close(); await fs.destroy();}
});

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

// Writer guess.cxx reserves integer portion-height/12, not the maximum line
// height. Isolated blank portions have no ink allowance; fitting terminal
// spaces still contribute their physical portion width to ODT alignment.
for (const [name, text, width, runs, expected, starts] of [
  ["fractional terminal size", "AB", 100, [[0, 2, 12.5, true]], [16.15], []],
  ["smaller italic terminal run", "AB", 100, [[0, 1, 24, false], [1, 1, 12, true]], [22.7], []],
  ["upright terminal run", "AB", 100, [[0, 1, 24, true], [1, 1, 12, false]], [21.6], []],
  ["word moved to next line", "A BCD", 40, [[0, 2, 24, true], [2, 3, 12.5, true]], [16.65, 23.65], [2]],
  ["mixed wrapped terminal runs", "AB CD EF", 40, [[0, 3, 12, true], [3, 3, 12.5, false], [6, 2, 18, true]], [36.6, 23.3], [6]],
  ["character wrap", "ABCDE", 15, [[0, 5, 12, true]], [15.5, 15.5, 8.3], [2, 4]],
  ["explicit line break", "AB\nCD", 100, [[0, 3, 12, true], [3, 2, 12, false]], [15.5, 14.4], [3]],
  ["blank line reset", "AB\n\nC", 100, [[0, 5, 12, true]], [15.5, 0, 8.3], [3, 4]],
  ["isolated italic blank", "AB ", 100, [[0, 2, 12, false], [2, 1, 24, true]], [28.8], []],
  ["upright terminal blank", "AB ", 100, [[0, 2, 12, true], [2, 1, 24, false]], [28.8], []],
  ["same-portion trailing blank", "AB ", 100, [[0, 3, 12, true]], [22.7], []],
  ["nonbreaking blank remains text", "AB\u00a0", 100, [[0, 4, 12, true]], [22.7], []],
  ["ordinary blank only", " ", 100, [[0, 1, 12, true]], [0], []],
  ["ordinary blanks and tab only", " \t ", 100, [[0, 3, 12, true]], [0], []],
  ["terminal tab", "AB\t", 100, [[0, 3, 12, true]], [14.4], []]
] as const) it(`retains ODT terminal italic allowance: ${name}`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  const bytes = new TextEncoder().encode(text);
  async function* styles() {
    for (const [start, length, size, italic] of runs) yield {start, length, size, italic, bold: false, fontFamily: "Courier" as const};
  }
  try {
    // Byte-at-a-time input crosses every run and line boundary; only retained
    // widths may differ from the preexisting Writer cell layout mode.
    const input = async function* () { for (const byte of bytes) yield Uint8Array.of(byte); };
    const original = await retainCellLines(storage, input(), styles(), width, signal, "writer");
    const lines = await retainCellLines(storage, input(), styles(), width, signal, "odt");
    assert.equal(lines.count, expected.length - 1);
    assert.equal(lines.count, original.count);
    assert.equal(lines.height, original.height);
    for (let index = 0; index <= lines.count; index++) {
      assert.ok(Math.abs(Number(await lines.widths.get(BigInt(index))) / 1_000_000 - expected[index]!) < 0.00001);
      assert.equal(await lines.baselines.get(BigInt(index)), await original.baselines.get(BigInt(index)));
      if (index < lines.count) {
        assert.equal(await lines.starts.get(BigInt(index)), BigInt(starts[index]!));
        assert.equal(await lines.starts.get(BigInt(index)), await original.starts.get(BigInt(index)));
      }
    }
  } finally {await storage.close(); await fs.destroy();}
});

for (const [name, text, width, expected, starts] of [
  ["fitting terminal blank", "AB ", 22.5, [22.5], []],
  ["overflowing terminal blank", "AB ", 22.4, [15], []],
  ["soft wrap before fitting final blank", "AB CD ", 23, [15, 22.5], [3]],
  ["soft wrap before overflowing final blank", "AB CD ", 22, [15, 15], [3]],
  ["hard break keeps preceding blank out of width", "AB \nCD ", 100, [15, 22.5], [4]],
  ["terminal tab", "AB\t", 100, [15], []],
  ["trimmed", "AB", 100, [15], []]
] as const) it(`scopes ODT terminal blank width: ${name}`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  try {
    for (const mode of ["odt", "writer", true, false] as const) {
      const lines = await retainCellLines(storage, (async function* () { for (const character of text) yield new TextEncoder().encode(character); })(),
        (async function* () { yield {start: 0, length: text.length, size: 12.5, fontFamily: "Courier" as const, bold: false, italic: false}; })(), width, signal, mode);
      assert.equal(lines.count, starts.length);
      for (let i = 0; i <= lines.count; i++) {
        assert.equal(Number(await lines.widths.get(BigInt(i))) / 1_000_000, mode === "odt" ? expected[i] : 15);
        if (i < lines.count) assert.equal(await lines.starts.get(BigInt(i)), BigInt(starts[i]!));
      }
    }
  } finally {await storage.close(); await fs.destroy();}
});

it("restarts negative tracking when a word with a fitting terminal blank moves", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  try {
    const lines = await retainCellLines(storage, (async function* () {yield new TextEncoder().encode("AB CD ");})(),
      (async function* () {yield {start: 0, length: 6, size: 12.5, fontFamily: "Courier" as const, bold: false, italic: false, characterSpacing: -20};})(), 30, signal, "odt");
    assert.equal(lines.count, 1);
    assert.equal(await lines.starts.get(0n), 3n);
    assert.equal(Number(await lines.widths.get(0n)) / 1_000_000, 14);
    assert.equal(Number(await lines.widths.get(1n)) / 1_000_000, 20.5);
  } finally {await storage.close(); await fs.destroy();}
});
