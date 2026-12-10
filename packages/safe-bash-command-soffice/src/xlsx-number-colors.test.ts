import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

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

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573,
// sc/qa/unit/data/xlsx/formats.xlsx (MPL-2.0).
it("paints the original LibreOffice negative currency section red through both APIs", async () => {
  const pdf = await convert(readFileSync(new URL("./fixtures/number-section-colors.xlsx", import.meta.url)));
  assert.equal(pdf.pageCount, 5);
  const red = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.color.r === 1 && g.color.g === 0 && g.color.b === 0);
  assert.ok(red.map(g => g.unicode).join("").includes("-$1,234.00"));
});

const cases = [
  { name: "red negative", format: "0;[RED]0", value: -1234, color: [1, 0, 0] },
  { name: "blue negative", format: "0;[BLUE]0", value: -1234, color: [0, 0, 1] },
  { name: "removed color", format: "0;0", value: -1234, color: [0, 0, 0] },
  { name: "direct font", format: "0;0", value: -1234, font: "FFFF0000", color: [1, 0, 0] },
  { name: "positive", format: "0;[RED]0", value: 1234, color: [0, 0, 0] },
  { name: "positive override", format: "[BLUE]0;[RED]0;[GREEN]0", value: 1234, color: [0, 0, 1] },
  { name: "zero", format: "[BLUE]0;[RED]0;[GREEN]0", value: 0, color: [0, 1, 0] },
  { name: "conditional section", format: "[RED][>100]0;[BLUE][<0]0;0", value: -2, color: [0, 0, 1] },
  { name: "conditional fallback font", format: "[RED][>100]0;[BLUE][<0]0;0", value: 2, font: "FFFF0000", color: [1, 0, 0] },
  { name: "cached formula", format: "0;[BLUE]0", value: -2, formula: "-2", color: [0, 0, 1] }
];
for (const example of cases) it(`prints number-format ${example.name} through both APIs`, async () => {
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const format = example.format.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("Sheet1"),
    "xl/styles.xml": `<styleSheet xmlns="${ns}"><numFmts count="1"><numFmt numFmtId="164" formatCode="${format}"/></numFmts><fonts count="1"><font><color rgb="${example.font ?? "FF000000"}"/></font></fonts><cellXfs count="1"><xf numFmtId="164" fontId="0"/></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData><row r="1"><c r="A1" s="0">${example.formula ? `<f>${example.formula}</f>` : ""}<v>${example.value}</v></c></row></sheetData></worksheet>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const pdf = await convert(input);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.ok(glyphs.length);
  for (const glyph of glyphs) assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], example.color);
});
