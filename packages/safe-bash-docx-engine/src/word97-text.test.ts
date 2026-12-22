import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { replaceDocumentText } from "./text-replace.js";
import { textContext } from "../tests/fixtures/text.js";

const source = new Uint8Array(readFileSync(new URL("../tests/fixtures/word97/source.doc", import.meta.url)));

it("replaces Word97 body text with Unicode while preserving the source", async () => {
  const input = new Uint8Array(source);
  let output = new Uint8Array();
  const result = await replaceDocumentText(input, { find: "Beta", with: "Βήτα — café 🚀", first: true, output: "-" }, {
    ...textContext, encoding: { order: "input", compression: "store" },
    stdout: { async write(bytes) { output = new Uint8Array(bytes); } }
  });
  expect(result.changed).toBe(true);
  expect(result.changes).toHaveLength(1);
  expect(input).toEqual(source);
  expect(output.subarray(0, 8)).toEqual(source.subarray(0, 8));
});

import { vi } from "vitest";
import { Word97Container } from "./word97-container.js";
import { DocumentBudget } from "./budget.js";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, statFusePath } from "@poe-code/safe-fs/core";
import type { TextReplaceOptions } from "./text-replace.js";

function inspect(bytes: Uint8Array = source) {
  const container = new Word97Container(bytes, new DocumentBudget());
  const word = container.streams.get("WordDocument")!, table = container.streams.get("1Table")!;
  const fib = new DataView(word.buffer), data = new DataView(table.buffer);
  const text = new TextDecoder("utf-16le").decode(word.subarray(fib.getUint32(24, true), fib.getUint32(28, true)));
  return { container, word, table, fib, data, text };
}
async function replace(options: Partial<TextReplaceOptions> = {}, input: Uint8Array = source) {
  let bytes = new Uint8Array();
  const result = await replaceDocumentText(input, { find: "Beta", with: "Βήτα — café 🚀", first: true, output: "-", ...options }, {
    ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(chunk) { bytes = new Uint8Array(chunk); } }
  });
  return { bytes, result, ...inspect(bytes) };
}

it("moves FIB stories, terminal CLX CP and both annotation boundaries by UTF-16 length", async () => {
  const before = inspect(), after = await replace();
  expect(after.text).toBe(before.text.replace("Beta", "Βήτα — café 🚀"));
  expect(after.result.changes[0]!.after.value.range).toEqual({ start: 27, end: 40 });
  expect(after.fib.getUint32(76, true)).toBe(147);
  expect(after.fib.getUint32(28, true)).toBe(2630);
  expect(after.word.subarray(80, 108)).toEqual(before.word.subarray(80, 108));
  expect(after.data.getUint32(9609, true)).toBe(291);
  // Comment BKF: start + sentinel; BKL: end + sentinel.
  expect([5790, 5794, 5802, 5806].map(at => after.data.getUint32(at, true))).toEqual([27, 148, 41, 148]);
  expect([5752, 5756, 5760, 5846, 5850].map(at => after.data.getUint32(at, true))).toEqual([5, 68, 254, 41, 254]);
  for (const [at, length] of [[5768, 16], [5884, 12], [5916, 56]])
    expect(after.table.subarray(at, at! + length!)).toEqual(before.table.subarray(at, at! + length!));
  for (const [name, bytes] of before.container.streams) if (!["WordDocument", "1Table"].includes(name))
    expect(after.container.streams.get(name)).toEqual(bytes);
  for (const page of [6, 7, 8]) {
    const count = before.word[page * 512 + 511]!;
    const at = page * 512;
    expect(after.word.subarray(at + (count + 1) * 4, at + 512)).toEqual(before.word.subarray(at + (count + 1) * 4, at + 512));
    for (let index = 0; index <= count; index++) {
      const old = before.fib.getUint32(at + index * 4, true);
      expect(after.fib.getUint32(at + index * 4, true)).toBe(old >= 2110 ? old + 20 : old);
    }
  }
});

it.each(["B", "", "Βήτα — café 🚀"])("preserves later stories with replacement %j", async replacement => {
  const before = inspect(), after = await replace({ with: replacement });
  expect(after.text).toBe(before.text.replace("Beta", replacement));
  const delta = replacement.length - 4;
  expect(after.data.getUint32(9609, true)).toBe(281 + delta);
  expect(after.data.getUint32(5802, true)).toBe(31 + delta);
  expect(after.text.slice(137 + delta)).toBe(before.text.slice(137));
});

it("selects the requested occurrence from original body text", async () => {
  const before = inspect(), second = await replace({ first: undefined, occurrence: 2, with: "B" });
  const start = before.text.indexOf("Beta", before.text.indexOf("Beta") + 4);
  expect(second.text).toBe(before.text.slice(0, start) + "B" + before.text.slice(start + 4));
  expect(second.data.getUint32(5802, true)).toBe(31);
  const all = await replace({ first: undefined, all: true, with: "B" });
  expect(all.text).toBe(before.text.slice(0, 137).replaceAll("Beta", "B") + before.text.slice(137));
  expect(all.result.changes).toHaveLength(2);
});

it("preserves exact bytes for unchanged and explicitly allowed absent matches", async () => {
  expect((await replace({ with: "Beta" })).bytes).toEqual(source);
  expect((await replace({ find: "absent", allowEmpty: true })).bytes).toEqual(source);
  await expect(replace({ find: "absent" })).rejects.toMatchObject({ code: "missing-selection" });
});

it.each(["encrypted", "compressed", "unknown table", "missing comment end", "bad piece end", "protected", "cycle"])("rejects %s before acquiring output", async variant => {
  const { container, fib, word, table, data } = inspect();
  if (variant === "encrypted") fib.setUint16(10, fib.getUint16(10, true) | 0x100, true);
  if (variant === "compressed") data.setUint32(9613, 0x40001000, true);
  if (variant === "unknown table") { fib.setUint32(154 + 40 * 8, 6202, true); fib.setUint32(158 + 40 * 8, 8, true); }
  if (variant === "missing comment end") fib.setUint32(158 + 43 * 8, 0, true);
  if (variant === "bad piece end") data.setUint32(9609, 280, true);
  if (variant === "protected") table[10418]! |= 2;
  const input = container.replace(new Map([["WordDocument", word], ["1Table", table]]));
  if (variant === "cycle") new DataView(input.buffer).setUint32(512 + 37 * 4, 37, true);
  const original = new Uint8Array(input), stage = vi.fn();
  await expect(replaceDocumentText(input, { find: "Beta", with: "Βήτα — café 🚀", first: true, output: "-" }, {
    ...textContext, encoding: { order: "input", compression: "store" }, stdout: { stage }
  })).rejects.toMatchObject({ code: "unsupported-profile" });
  expect(stage).not.toHaveBeenCalled();
  expect(input).toEqual(original);
});

it.each([{ with: "x".repeat(300) }, { with: "new\rparagraph" }, { find: "Alpha", bold: true }, { scope: "comments" as const },
  { find: "Beta", limit: [{ name: "work" as const, value: 1 }] }])("rejects unsupported edits and budgets without writing: %j", async options => {
  const write = vi.fn();
  await expect(replaceDocumentText(source, { find: "Beta", with: "longer", first: true, output: "-", ...options }, {
    ...textContext, encoding: { order: "input", compression: "store" }, stdout: { write }
  })).rejects.toBeDefined();
  expect(write).not.toHaveBeenCalled();
});

it("atomically publishes a separate file and retains source and existing output on failure", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.doc", source);
    await writeFuseFile(fs, "/edited.doc", Uint8Array.of(7));
    const input = { path: "/source.doc", stat: await statFusePath(fs, "/source.doc") };
    const context = { ...textContext, filesystem: fs, encoding: { order: "input" as const, compression: "store" as const } };
    const options = { input, find: "Beta", with: "Βήτα — café 🚀", first: true, output: "/edited.doc", force: true };
    await expect(replaceDocumentText(source, { ...options, with: "x".repeat(300) }, context)).rejects.toMatchObject({ code: "unsupported-profile" });
    expect(await readFuseFile(fs, "/edited.doc")).toEqual(Uint8Array.of(7));
    const publish = vi.spyOn(fs, "publish");
    await replaceDocumentText(source, options, context);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(await readFuseFile(fs, "/source.doc")).toEqual(source);
    expect(inspect(await readFuseFile(fs, "/edited.doc")).text).toContain("Βήτα — café 🚀");
  } finally { await fs.destroy(); }
});

it("moves each CLX piece boundary and the FC of later Unicode pieces", async () => {
  const { container, word, table, fib } = inspect();
  // Extend the table inside its already allocated final sector, splitting body and later stories.
  const expanded = new Uint8Array(table.length + 12);
  expanded.set(table.subarray(0, 9600));
  expanded.set(table.subarray(9621), 9633);
  const pieces = new DataView(expanded.buffer);
  expanded[9600] = 2; pieces.setUint32(9601, 28, true);
  for (const [index, cp] of [0, 137, 281].entries()) pieces.setUint32(9605 + index * 4, cp, true);
  for (const [index, cp] of [0, 137].entries()) {
    pieces.setUint16(9617 + index * 8, 0x50, true);
    pieces.setUint32(9619 + index * 8, 2048 + cp * 2, true);
  }
  fib.setUint32(422, 33, true);
  for (let index = 0; index < fib.getUint16(152, true); index++) {
    const at = 154 + index * 8, offset = fib.getUint32(at, true);
    if (offset >= 9621) fib.setUint32(at, offset + 12, true);
  }
  const input = container.replace(new Map([["WordDocument", word]]));
  const directory = Buffer.from(input).indexOf(Buffer.from("1Table\0", "utf16le"));
  expect(directory).toBeGreaterThan(0);
  const file = new DataView(input.buffer), firstSector = file.getUint32(directory + 116, true);
  file.setUint32(directory + 120, expanded.length, true);
  input.set(expanded, (firstSector + 1) * 512);
  const result = await replace({}, input);
  expect([9605, 9609, 9613].map(at => result.data.getUint32(at, true))).toEqual([0, 147, 291]);
  expect(result.data.getUint32(9627, true)).toBe(2048 + 147 * 2);
  expect(result.text).toBe(inspect().text.replace("Beta", "Βήτα — café 🚀"));
});
