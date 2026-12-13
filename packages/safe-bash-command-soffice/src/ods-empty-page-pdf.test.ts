import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

async function convert(input: Uint8Array, route: string, extension = "ods") {
  const args = ["--convert-to", "pdf", "--outdir", "/out", `/input.${extension}`];
  if (route === "buffered") {
    const files = new Map([[`/input.${extension}`, input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(files.get(`/input.${extension}`), input);
    return files.get("/out/input.pdf")!;
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, `/input.${extension}`, input);
  let stderr = "";
  const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(await readFuseFile(fs, `/input.${extension}`), input);
  return readFuseFile(fs, "/out/input.pdf");
}

// LibreOffice core (MPL-2.0), sc/qa/unit/data/ods/
// tdf88782_AutofillLinearNumbersInMergedCells.ods, revision
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573; SHA256:
// 493bd9eb57c18bc7ce75a31546e0155c12a8a89524755319ebdfe757eabee2d9.
// The filled control changes only AF52 to 123, splitting its repeated cell run.
it("omits an empty automatic ODS page and preserves a populated continuation", async () => {
  const outputs = [];
  for (const name of ["merged-autofill", "merged-autofill-filled"]) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${name}.ods`, import.meta.url)));
    const bytes = await convert(input, "buffered");
    assert.deepEqual(await convert(input, "command"), bytes);
    outputs.push(PdfDocument.load(bytes));
  }
  const [original, filled] = outputs;
  assert.equal(original!.pageCount, 5);
  assert.equal(filled!.pageCount, 6);
  assert.ok(filled!.getPage(5).extractText().includes("123"));
  for (let page = 0; page < 5; page++) {
    assert.equal(original!.getPage(page).extractText(), filled!.getPage(page).extractText());
    assert.deepEqual(original!.getPage(page).evaluateDisplayList().paths, filled!.getPage(page).evaluateDisplayList().paths);
  }
});

it("omits empty explicit-range and paint-only regions without losing fills on populated pages", async () => {
  const original = new Uint8Array(await readFile(new URL("./fixtures/merged-autofill.ods", import.meta.url)));
  const filled = new Uint8Array(await readFile(new URL("./fixtures/merged-autofill-filled.ods", import.meta.url)));
  const reference = PdfDocument.load(await convert(original, "buffered"));
  for (const variant of ["explicit", "blank-selection", "paint", "paint-with-content"]) {
    const entries = readZipArchiveEntries(variant.startsWith("paint") ? filled : original);
    let content = new TextDecoder().decode(entries.get("content.xml")!);
    if (variant.startsWith("paint")) {
      content = content.replace("</office:automatic-styles>", '<style:style style:name="qaRed" style:family="table-cell"><style:table-cell-properties fo:background-color="#ff0000"/></style:style></office:automatic-styles>');
      content = content.replace('<table:table-cell office:value-type="float" office:value="123"><text:p>123</text:p></table:table-cell>',
        variant === "paint" ? '<table:table-cell table:style-name="qaRed"/>' : '<table:table-cell table:style-name="qaRed" office:value-type="float" office:value="123"><text:p>123</text:p></table:table-cell>');
    } else {
      content = content.replace('<table:table table:name="Munka1"', `<table:table table:print-ranges="Munka1.${variant === "explicit" ? "A1" : "AF52"}:Munka1.AG52" table:name="Munka1"`);
    }
    entries.set("content.xml", new TextEncoder().encode(content));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const bytes = await convert(input, "buffered");
    // Keep explicit-range suppression and painted-continuation wrapper parity.
    if (variant === "blank-selection" || variant === "paint-with-content") assert.deepEqual(await convert(input, "command"), bytes, variant);
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, variant === "blank-selection" ? 1 : variant === "paint-with-content" ? 6 : 5, variant);
    if (variant === "blank-selection") {
      assert.equal(pdf.getPage(0).extractText(), "");
      continue;
    }
    for (let page = 0; page < 5; page++) {
      assert.equal(pdf.getPage(page).extractText(), reference.getPage(page).extractText(), variant);
      assert.deepEqual(pdf.getPage(page).evaluateDisplayList().paths, reference.getPage(page).evaluateDisplayList().paths, variant);
    }
    if (variant === "paint-with-content") {
      assert.ok(pdf.getPage(5).extractText().includes("123"));
      assert.ok(pdf.getPage(5).evaluateDisplayList().paths.some(path => path.fillColor?.r === 1 && path.fillColor.g === 0 && path.fillColor.b === 0));
    }
  }
});

// Native LibreOffice XLSX conversion of the pinned ODS fixture above.
it("omits empty XLSX pages through both APIs and preserves populated continuations", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/merged-autofill.xlsx", import.meta.url)));
  const outputs = [];
  for (const cell of [
    "",
    '<c r="AF52" t="n"><v>123</v></c>',
    '<c r="AF52" t="inlineStr"><is><t/></is></c>',
    '<c r="AF52" t="str"><f>""</f><v/></c>',
    '<c r="AF52" t="inlineStr"><is><t xml:space="preserve"> </t></is></c>',
    '<c r="AF52" t="inlineStr"><is><r><t/></r></is></c>',
    '<c r="AF52" t="inlineStr"><is><r><rPr><b/></rPr><t/></r></is></c>',
    '<c r="AF52" t="str"><v/></c>',
    '<c r="AF52" t="inlineStr"><is><r><rPr/><t/></r></is></c>'
  ]) {
    const entries = readZipArchiveEntries(input);
    if (cell) {
      const xml = new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml")!);
      assert.ok(xml.includes('</row></sheetData>'));
      entries.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(xml.replace('</row></sheetData>', `${cell}</row></sheetData>`)));
    }
    const bytes = await convert(createStoredZipArchive(Object.fromEntries(entries)), "buffered", "xlsx");
    // Keep absent, populated and empty styled continuation wrapper parity.
    if (!cell || cell.includes("<v>123</v>") || cell.includes("<rPr/>")) assert.deepEqual(await convert(createStoredZipArchive(Object.fromEntries(entries)), "command", "xlsx"), bytes);
    outputs.push(PdfDocument.load(bytes));
  }
  const [original, filled] = outputs;
  assert.equal(original!.pageCount, 5);
  assert.deepEqual(outputs.map(pdf => pdf.pageCount), [5, 6, 5, 6, 6, 5, 6, 5, 6]);
  assert.ok(filled!.getPage(5).extractText().includes("123"));
  for (let page = 0; page < 5; page++) {
    for (const variant of outputs.slice(1)) {
      assert.equal(original!.getPage(page).extractText(), variant.getPage(page).extractText());
      assert.deepEqual(original!.getPage(page).evaluateDisplayList().paths, variant.getPage(page).evaluateDisplayList().paths);
    }
  }
});

it("numbers retained empty rich-text pages in XLSX footers through both APIs", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/merged-autofill.xlsx", import.meta.url)));
  for (const [properties, pages] of [["", 5], ["<rPr/>", 6], ["<rPr><b/></rPr>", 6]] as const) {
    const entries = readZipArchiveEntries(input);
    let xml = new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml")!);
    xml = xml.replace('</row></sheetData>', `<c r="AF52" t="inlineStr"><is><r>${properties}<t/></r></is></c></row></sheetData>`);
    assert.ok(xml.includes("<oddFooter>"));
    const start = xml.indexOf("<oddFooter>"), end = xml.indexOf("</oddFooter>", start);
    xml = xml.slice(0, start) + "<oddFooter>&amp;CPage &amp;P of &amp;N" + xml.slice(end);
    entries.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(xml));
    const fixture = createStoredZipArchive(Object.fromEntries(entries));
    const bytes = await convert(fixture, "buffered", "xlsx");
    // Plain and empty-property runs cover suppressed and retained footer pages.
    if (properties !== "<rPr><b/></rPr>") assert.deepEqual(await convert(fixture, "command", "xlsx"), bytes);
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, pages);
    for (let page = 0; page < pages; page++) {
      assert.ok(pdf.getPage(page).extractText().includes(`Page ${page + 1} of ${pages}`));
    }
  }
});
