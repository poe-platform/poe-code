import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createDiffpdfCommands, type DiffpdfCommandsOptions } from "./index.js";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { describeChanges } from "./details.js";

function pdf(...texts: string[]) {
  const doc = PdfDocument.create();
  for (const text of texts) doc.addPage([300, 200]).drawText(text, { x: 20, y: 90, size: 10 });
  return doc.save();
}

async function compare(a: Uint8Array, b: Uint8Array, args: string[], alias = "diffpdf", options: DiffpdfCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/a.pdf", a); await writeFuseFile(fs, "/b.pdf", b);
    let stdout = "", stderr = "";
    const result = await createDiffpdfCommands(options).find(command => command.name === alias)!.execute({
      command: alias, args: createCommandArguments([...args, "/a.pdf", "/b.pdf"]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(await readFuseFile(fs, "/a.pdf")).toEqual(a);
    expect(await readFuseFile(fs, "/b.pdf")).toEqual(b);
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

// Headless review contract: retain page summaries, with opt-in text changes.
// Upstream DiffPDF 2.1.3.1 help.html exposes highlighting through its GUI.
test("details identify separate word replacements without unchanged context", async () => {
  expect(await compare(pdf("one old middle last end"), pdf("one new middle next end"), ["--words", "--details"]))
    .toEqual({ exitCode: 1, stderr: "", stdout: "Page 1 differs (words)\n- words 2: [\"old\"]\n+ words 2: [\"new\"]\n- words 4: [\"last\"]\n+ words 4: [\"next\"]\n" });
});

test("character details report characters instead of whole changed words", async () => {
  expect(await compare(pdf("cat"), pdf("cut"), ["-c", "--details"]))
    .toEqual({ exitCode: 1, stderr: "", stdout: "Page 1 differs (characters)\n- characters 2: \"a\"\n+ characters 2: \"u\"\n" });
});

test("details preserve equality, default summaries and word boundary semantics", async () => {
  expect(await compare(pdf("same"), pdf("same"), ["--details"]))
    .toEqual({ exitCode: 0, stderr: "", stdout: "" });
  expect(await compare(pdf("old"), pdf("new"), []))
    .toEqual({ exitCode: 1, stderr: "", stdout: "Page 1 differs (text)\n" });
  expect(await compare(pdf("A B"), pdf("AB"), ["-c", "--details"]))
    .toEqual({ exitCode: 0, stderr: "", stdout: "" });
  expect(await compare(pdf("A B"), pdf("AB"), ["-w", "--details"]))
    .toEqual({ exitCode: 1, stderr: "", stdout: "Page 1 differs (words)\n- words 1-2: [\"A\",\"B\"]\n+ words 1: [\"AB\"]\n" });
});

test("details use selected original page numbers through pdfdiff", async () => {
  expect(await compare(pdf("skip", "one old end"), pdf("one new end"), ["--pages1", "2", "--words", "--details"], "pdfdiff"))
    .toEqual({ exitCode: 1, stderr: "", stdout: "Pages 2 / 1 differ (words)\n- words 2: [\"old\"]\n+ words 2: [\"new\"]\n" });
});

test("text details report word positions on added and removed pages", async () => {
  expect(await compare(pdf("old"), pdf("new", "added"), ["--details"]))
    .toEqual({ exitCode: 1, stderr: "", stdout: "Page 1 differs (text)\n- words 1: [\"old\"]\n+ words 1: [\"new\"]\nPage 2 differs (text)\n+ words 1: [\"added\"]\n" });
  expect(await compare(pdf("kept", "removed"), pdf("kept"), ["--details"]))
    .toEqual({ exitCode: 1, stderr: "", stdout: "Page 2 differs (text)\n- words 1: [\"removed\"]\n" });
});

test("details exclude margin words and explain geometry-only changes", async () => {
  const make = (header: string, x = 20) => {
    const doc = PdfDocument.create(), page = doc.addPage([300, 200]);
    page.drawText(header, { x: 20, y: 185, size: 8 });
    page.drawText("BODY", { x, y: 90, size: 10 });
    return doc.save();
  };
  expect(await compare(make("OLD"), make("NEW"), ["--details", "--margins", "30,0,0,0"]))
    .toEqual({ exitCode: 0, stderr: "", stdout: "" });
  expect(await compare(make("OLD"), make("NEW", 30), ["--layout", "--details", "--margins", "30,0,0,0"]))
    .toEqual({ exitCode: 1, stderr: "", stdout: "Page 1 differs (layout)\n  Page or text geometry differs; text is unchanged.\n" });
});


test("word insertions and deletions do not mark the remaining words as changed", async () => {
  expect(await compare(pdf("one end"), pdf("one added end"), ["-w", "--details"]))
    .toEqual({ exitCode: 1, stderr: "", stdout: 'Page 1 differs (words)\n+ words 2: ["added"]\n' });
  expect(await compare(pdf("one removed end"), pdf("one end"), ["-w", "--details"]))
    .toEqual({ exitCode: 1, stderr: "", stdout: 'Page 1 differs (words)\n- words 2: ["removed"]\n' });
});

test("detail alignment is bounded without imposing its limit on summaries", async () => {
  const a = pdf("a b"), b = pdf("c d"), options = { limits: { maxDiffCells: 8 } };
  await expect(compare(a, b, ["-w", "--details"], "diffpdf", options)).rejects.toThrow("detail comparison cell limit");
  expect(await compare(a, b, ["-w"], "diffpdf", options))
    .toEqual({ exitCode: 1, stderr: "", stdout: "Page 1 differs (words)\n" });
  expect(await compare(pdf("one old end"), pdf("one new end"), ["-w", "--details"], "diffpdf", { limits: { maxDiffCells: 4 } }))
    .toEqual({ exitCode: 1, stderr: "", stdout: 'Page 1 differs (words)\n- words 2: ["old"]\n+ words 2: ["new"]\n' });
});

test("detail alignment yields to cancellation during matrix work", async () => {
  const controller = new AbortController(), reason = new Error("cancel detailed review");
  registerYieldCheckpoint(controller.signal, () => controller.abort(reason));
  await expect(describeChanges(Array(100).fill("old"), Array(100).fill("new"), "words", 20_000, controller.signal))
    .rejects.toBe(reason);
});

test("detail values escape controls and count Unicode characters rather than UTF-16 units", async () => {
  const signal = new AbortController().signal;
  expect(await describeChanges(["keep", "old\n\u001b"], ["keep", "new"], "words", 4, signal))
    .toEqual(['- words 2: ["old\\n\\u001b"]\n', '+ words 2: ["new"]\n']);
  expect(await describeChanges([..."😀cat"], [..."😀cut"], "characters", 4, signal))
    .toEqual(['- characters 3: "a"\n', '+ characters 3: "u"\n']);
});

test("SDK options enable the same review details as the CLI flag", async () => {
  expect(await compare(pdf("old"), pdf("new"), ["-w"], "diffpdf", { details: true }))
    .toEqual({ exitCode: 1, stderr: "", stdout: 'Page 1 differs (words)\n- words 1: ["old"]\n+ words 1: ["new"]\n' });
});

// DiffPDF 2.1.3.1 textitem.cpp getWords compares word sequences per page;
// reflow changes placement, not wording. Text mode follows that contract.
test.each(["default", "text", "words"])("%s comparison ignores reflow", async selection => {
  const args = selection === "default" ? [] : [`--${selection}`];
  const make = (last: string) => {
    const doc = PdfDocument.create(), page = doc.addPage([300, 200]);
    page.drawText("one", { x: 20, y: 90, size: 10 });
    page.drawText(last, { x: 20, y: 70, size: 10 });
    return doc.save();
  };
  const original = pdf("one two"), reflowed = make("two");
  expect(await compare(original, reflowed, args))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(await compare(original, reflowed, [...args, "--details"]))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
  const mode = args.includes("--words") ? "words" : "text";
  expect(await compare(original, make("new"), [...args, "--details"]))
    .toEqual({ exitCode: 1, stdout: `Page 1 differs (${mode})\n- words 2: ["two"]\n+ words 2: ["new"]\n`, stderr: "" });
});

test("text preserves word boundaries and order while layout still detects reflow", async () => {
  const original = pdf("one two");
  for (const changed of [pdf("onetwo"), pdf("two one")]) {
    expect(await compare(original, changed, []))
      .toEqual({ exitCode: 1, stdout: "Page 1 differs (text)\n", stderr: "" });
  }
  const doc = PdfDocument.create(), page = doc.addPage([300, 200]);
  page.drawText("one", { x: 20, y: 90, size: 10 });
  page.drawText("two", { x: 20, y: 70, size: 10 });
  expect(await compare(original, doc.save(), ["--layout"]))
    .toEqual({ exitCode: 1, stdout: "Page 1 differs (layout)\n", stderr: "" });
});
