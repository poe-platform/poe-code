import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { xlsxMetadata } from "./xlsx-parts.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";


async function convert(input: Uint8Array) {
  let reference: Uint8Array | undefined;
  for (const route of ["bytes", "command"]) {
    const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    const args = ["--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
    let stderr = "";
    const result = route === "bytes" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    const output = route === "bytes" ? files.get("/out/input.pdf")! : await readFuseFile(fs, "/out/input.pdf");
    if (reference) assert.deepEqual(output, reference);
    reference = output;
    assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), new Uint8Array(input));
  }
  return PdfDocument.load(reference!);
}

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0):
// sc/qa/unit/data/xlsx/tdf130104_indent.xlsx. ASCII control changes only 缩进
// to "CN "; the paired control additionally removes alignment@indent.
for (const indented of [true, false]) it(`prints Calc three-space indentation, indented=${indented}`, async () => {
  const input = readFileSync(new URL(`./fixtures/indent-${indented ? "ascii" : "none"}.xlsx`, import.meta.url));
  const pdf = await convert(input);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const labels = glyphs.filter(g => g.unicode === "I");
  assert.equal(labels.length, 11);
  for (const [level, label] of labels.entries()) {
    assert.ok(Math.abs(label.matrix[4] - labels[0]!.matrix[4] - (indented ? 7.5 * level : 0)) < 0.05,
      `indent ${level}: ${label.matrix[4] - labels[0]!.matrix[4]}`);
    assert.equal(label.fontSize, 10);
  }
  const spaces = glyphs.filter(g => g.unicode === " ");
  for (let i = 1; i < spaces.length; i++) {
    const before = spaces[i - 1]!, after = spaces[i]!;
    if (before.baselineY === after.baselineY && Math.abs(after.matrix[4] - before.matrix[4]) < 3)
      assert.ok(Math.abs(after.matrix[4] - before.matrix[4] - 2.5) < 0.001, "space rulers keep 10pt Times spacing");
  }
});

for (const command of [false, true]) it(`keeps unsupported CJK rejection and the existing PDF (command=${command})`, async () => {
  const input = readFileSync(new URL("./fixtures/tdf130104_indent.xlsx", import.meta.url));
  const sentinel = new TextEncoder().encode("existing destination");
  const files = new Map<string, Uint8Array>([["/input.xlsx", input], ["/input.pdf", sentinel]]);
  const fs = createMemoryFuseFileSystem();
  for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
  const args = ["--convert-to", "pdf", "/input.xlsx"];
  let stderr = "";
  const result = command ? await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 1);
  assert.ok(("stderr" in result ? result.stderr : stderr).includes("font coverage"));
  assert.deepEqual(command ? await readFuseFile(fs, "/input.xlsx") : files.get("/input.xlsx"), command ? new Uint8Array(input) : input);
  assert.deepEqual(command ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf"), sentinel);
});

it("reserves the three-space indent when wrapping and sizing automatic rows", async () => {
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("Sheet1"),
    "xl/styles.xml": `<styleSheet xmlns="${ns}"><fonts count="1"><font><sz val="10"/><name val="Times New Roman"/></font></fonts><cellXfs count="2"><xf fontId="0"><alignment indent="4" wrapText="1" vertical="top"/></xf><xf fontId="0"><alignment vertical="top"/></xf></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetViews><sheetView workbookViewId="0"/></sheetViews><cols><col min="1" max="1" width="14" customWidth="1"/></cols><sheetData><row r="1"><c r="A1" s="0" t="inlineStr"><is><t>Alpha Beta Gamma Delta</t></is></c></row><row r="2"><c r="A2" s="1" t="inlineStr"><is><t>Next</t></is></c></row></sheetData></worksheet>`
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
  const pdf = await convert(input);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const next = glyphs.findIndex(g => g.unicode === "N");
  const text = glyphs.slice(0, next);
  assert.equal(new Set(text.map(g => g.baselineY)).size, 4, "each word needs its own line after the 30pt indent");
  assert.ok(Math.abs(text[0]!.matrix[4] - glyphs[next]!.matrix[4] - 30) < 0.01);
  assert.ok(Math.min(...text.map(g => g.bbox[1])) > glyphs[next]!.bbox[3], "automatic row contains all four lines without overlap");
});
