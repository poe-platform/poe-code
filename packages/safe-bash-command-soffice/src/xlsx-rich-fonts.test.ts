import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

function workbook(properties: string): Uint8Array {
  const parts = {...xlsxMetadata("Fonts"),
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="60" customWidth="1"/></cols><sheetData><row r="1" ht="45" customHeight="1"><c r="A1" t="inlineStr"><is><r><t>é before </t></r><r><rPr>${properties}</rPr><t>BIG</t></r><r><t> after</t></r></is></c></row></sheetData></worksheet>`};
  return createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}

async function convert(input: Uint8Array, command: boolean, previous?: Uint8Array) {
  const args = ["--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
  const files = new Map([["/input.xlsx", input]]);
  if (previous) files.set("/out/input.pdf", previous);
  if (!command) {
    const result = await runSofficeCli(args, files);
    return {...result, output: files.get("/out/input.pdf")};
  }
  const fs = createMemoryFuseFileSystem();
  for (const [name, bytes] of files) { await mkdirFusePath(fs, name.slice(0, name.lastIndexOf("/")) || "/", {recursive: true}); await writeFuseFile(fs, name, bytes); }
  let stderr = "";
  const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}} });
  return {...result, stderr, output: await readFuseFile(fs, "/out/input.pdf").catch(() => undefined)};
}

for (const properties of ['<rFont val="Times New Roman"/>', '<sz val="24"/>', '<rFont val="Times New Roman"/><sz val="24"/>']) {
  it(`renders mixed rich-text fonts and sizes: ${properties}`, async () => {
    let reference: Uint8Array | undefined;
    for (const command of [false, true]) {
      const result = await convert(workbook(properties + '<u val="single"/>'), command);
      assert.equal(result.exitCode, 0, result.stderr);
      const pdf = PdfDocument.load(result.output!);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "é before BIG after");
      const large = glyphs.slice(9, 12), plain = [...glyphs.slice(0, 9), ...glyphs.slice(12)];
      assert.ok(large.every(glyph => glyph.fontSize === (properties.includes("sz") ? 24 : plain[0]!.fontSize)));
      assert.ok(large.every(glyph => glyph.fontName?.includes(properties.includes("rFont") ? "LiberationSerif" : "LiberationSans")));
      assert.ok(plain.every(glyph => glyph.fontName?.includes("LiberationSans") && glyph.fontSize === plain[0]!.fontSize));
      assert.equal(new Set(glyphs.map(glyph => glyph.baselineY)).size, 1);
      assert.ok(glyphs[12]!.bbox[0] >= glyphs[11]!.bbox[2] - 1, "following text starts after the larger run");
      const undecorated = await convert(workbook(properties), command);
      assert.equal(undecorated.exitCode, 0, undecorated.stderr);
      assert.notDeepEqual(pdf.renderPageToPng(0, {scale: 1}), PdfDocument.load(undecorated.output!).renderPageToPng(0, {scale: 1}), "underline remains visible");
      if (reference) assert.deepEqual(result.output, reference);
      reference = result.output;
    }
  });
}

for (const command of [false, true]) it(`keeps rich-text failures atomic (command=${command})`, async () => {
  for (const previous of [undefined, new TextEncoder().encode("existing PDF")]) {
    const result = await convert(workbook('<rFont val="Arial"/><sz val="24"/><strike/>'), command, previous);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.output, previous);
  }
});

// LibreOffice core (MPL-2.0), sc/qa/unit/data/xlsx/formats.xlsx at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573; SHA256
// 7bc3a117aa8f74fa1093376581fec69a0128415f60474455ae27c5ad2440f3f3.
for (const hidden of [false, true]) it(`exports the rich-font corpus workbook (hide fraction sheet=${hidden})`, async () => {
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/rich-font-formats.xlsx", import.meta.url))));
  const name = hidden ? "xl/workbook.xml" : "xl/styles.xml";
  const xml = new TextDecoder().decode(entries.get(name)!);
  const before = hidden ? 'name="Sheet3" sheetId="3" state="visible"' : 'formatCode="#&quot;  &quot;?/?"';
  const after = hidden ? 'name="Sheet3" sheetId="3" state="hidden"' : 'formatCode="# ?/?"';
  assert.ok(xml.includes(before));
  entries.set(name, new TextEncoder().encode(xml.replace(before, after)));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  const buffered = await convert(input, false), command = await convert(input, true);
  assert.equal(buffered.exitCode, 0, buffered.stderr);
  assert.equal(command.exitCode, 0, command.stderr);
  assert.deepEqual(command.output, buffered.output);
  const pdf = PdfDocument.load(buffered.output!);
  assert.equal(pdf.pageCount, hidden ? 4 : 5);
  assert.ok(pdf.extractText().includes("text14 space"));
});

for (const mode of ["wrap", "shrink", "multiline"]) it(`keeps rich-font runs positioned during ${mode}`, async () => {
  const entries = readZipArchiveEntries(workbook('<rFont val="Times New Roman"/><sz val="24"/>'));
  let sheet = new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml")!);
  if (mode === "multiline") sheet = sheet.replace("é before ", "é before\n");
  else sheet = sheet.replace('width="60"', 'width="12"');
  entries.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(sheet));
  if (mode !== "multiline") {
    const styles = new TextDecoder().decode(entries.get("xl/styles.xml")!);
    entries.set("xl/styles.xml", new TextEncoder().encode(styles.replace('xfId="0"/>', `xfId="0"><alignment ${mode === "wrap" ? 'wrapText="1"' : 'shrinkToFit="1"'}/></xf>`)));
  }
  const result = await convert(createStoredZipArchive(Object.fromEntries(entries)), false);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(result.output!).getPage(0).evaluateDisplayList().glyphs;
  const big = glyphs.filter(glyph => "BIG".includes(glyph.unicode));
  assert.equal(big.map(glyph => glyph.unicode).join(""), "BIG");
  assert.ok(big.every(glyph => glyph.fontName?.includes("LiberationSerif")));
  const plain = glyphs.find(glyph => glyph.unicode === "é")!;
  assert.ok(big.every(glyph => glyph.fontSize > plain.fontSize));
  if (mode === "shrink") {
    assert.ok(big.every(glyph => glyph.fontSize < 24));
    assert.equal(new Set(glyphs.map(glyph => glyph.baselineY)).size, 1);
  } else assert.ok(new Set(glyphs.map(glyph => glyph.baselineY)).size > 1);
});
