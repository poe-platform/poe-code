import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeCli, runSofficeFileCli } from "./index.js";
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
function fixture(problem = "", pageBreak = false) {
  const ref = (id: number) => `<w:r><w:endnoteReference w:id="${id}"/></w:r>`;
  const note = (id: number, text: string) => `<w:endnote w:id="${id}"><w:p><w:pPr><w:pStyle w:val="EndnoteText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="EndnoteReference"/></w:rPr><w:endnoteRef/><w:t>${text}</w:t></w:r></w:p></w:endnote>`;
  const entries: Record<string, string> = {
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Result confirmed.</w:t></w:r>${ref(12)}</w:p><w:p><w:r>${pageBreak ? '<w:br w:type="page"/>' : ""}<w:t>Second finding.</w:t></w:r>${ref(7)}${problem === "repeated" ? ref(12) : ""}</w:p><w:sectPr/></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="${r}/endnotes" Target="notes/endnotes1.xml"/></Relationships>`,
    "word/notes/endnotes1.xml": `<w:endnotes xmlns:w="${w}"><w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote><w:endnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:endnote>${note(7, "Second evidence.")}${note(12, "Evidence verified by Ada.")}${note(99, "Unused note.")}</w:endnotes>`
  };
  if (problem === "dangling") entries["word/notes/endnotes1.xml"] = `<w:endnotes xmlns:w="${w}"/>`;
  if (problem === "missing-part") delete entries["word/notes/endnotes1.xml"];
  if (problem === "missing-rels") delete entries["word/_rels/document.xml.rels"];
  const content: Record<string, string> = {table: '<w:tbl/>', field: '<w:fldChar w:fldCharType="begin"/>', format: '<w:rPr><w:rtl/></w:rPr>', break: '<w:br w:type="page"/>', nested: '<w:endnoteReference w:id="99"/>'};
  if (content[problem]) entries["word/notes/endnotes1.xml"] = entries["word/notes/endnotes1.xml"]!.replace("<w:endnoteRef/>", content[problem] + "<w:endnoteRef/>");
  if (problem === "no-marker") entries["word/notes/endnotes1.xml"] = entries["word/notes/endnotes1.xml"]!.replace("<w:endnoteRef/>", "");
  if (problem === "duplicate") entries["word/notes/endnotes1.xml"] = entries["word/notes/endnotes1.xml"]!.replace('w:id="12"', 'w:id="7"');
  if (problem === "external") entries["word/_rels/document.xml.rels"] = entries["word/_rels/document.xml.rels"]!.replace('Target="notes/endnotes1.xml"', 'Target="https://example.com/notes.xml" TargetMode="External"');
  if (problem === "custom") entries["word/document.xml"] = entries["word/document.xml"]!.replace('<w:sectPr/>', '<w:sectPr><w:endnotePr><w:numFmt w:val="unknown"/></w:endnotePr></w:sectPr>');
  if (problem === "settings") entries["word/settings.xml"] = `<w:settings xmlns:w="${w}"><w:endnotePr><w:pos w:val="sectEnd"/></w:endnotePr></w:settings>`;
  if (problem === "columns") entries["word/document.xml"] = entries["word/document.xml"]!.replace('<w:sectPr/>', '<w:sectPr><w:cols w:num="2"/></w:sectPr>');
  if (problem === "sections") entries["word/document.xml"] = entries["word/document.xml"]!.replace('<w:sectPr/>', '<w:p><w:pPr><w:sectPr/></w:pPr></w:p><w:sectPr/>');
  if (problem === "body-table") entries["word/document.xml"] = entries["word/document.xml"]!.replace('<w:body>', '<w:body><w:tbl><w:tr><w:tc>').replace('<w:sectPr/>', '</w:tc></w:tr></w:tbl><w:sectPr/>');
  if (problem === "custom-marker") entries["word/document.xml"] = entries["word/document.xml"]!.replace('<w:endnoteReference ', '<w:endnoteReference w:customMarkFollows="1" ');
  if (problem === "no-notes") entries["word/document.xml"] = entries["word/document.xml"]!.replace(ref(12), "").replace(ref(7), "");
  if (problem === "long") {
    // Short pages exercise continuation without rendering thousands of glyphs.
    entries["word/document.xml"] = entries["word/document.xml"]!.replace('<w:sectPr/>', '<w:sectPr><w:pgSz w:w="2880" w:h="2880"/><w:pgMar w:left="360" w:right="360" w:top="360" w:bottom="360"/></w:sectPr>');
    entries["word/notes/endnotes1.xml"] = entries["word/notes/endnotes1.xml"]!.replace("Evidence verified by Ada.", "Long evidence. ".repeat(24) + "Final evidence.");
  }
  return createStoredZipArchive(Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, new TextEncoder().encode(value)])));
}
const modes = ["sync", "async", "retained", "soffice", "libreoffice"] as const;
async function convert(mode: typeof modes[number], input: Uint8Array) {
  const previous = Uint8Array.of(1, 2, 3), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  let diagnostic = "";
  const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } };
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : mode === "retained" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await (mode === "libreoffice" ? createLibreofficeCommand() : createSofficeCommand()).execute({command: mode, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  if ("stderr" in result) diagnostic = result.stderr as string;
  const buffered = mode === "sync" || mode === "async";
  assert.deepEqual(buffered ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), input);
  return {result, diagnostic, previous, output: buffered ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf")};
}
for (const mode of modes) {
  if (mode !== "libreoffice") it(`generates an omitted endnote marker without changing numbering or layout (${mode})`, async () => {
    const omitted = await convert(mode, fixture("no-marker"));
    const explicit = await convert(mode, fixture());
    assert.equal(omitted.result.exitCode, 0, omitted.diagnostic);
    assert.equal(explicit.result.exitCode, 0, explicit.diagnostic);
    const actual = PdfDocument.load(omitted.output), expected = PdfDocument.load(explicit.output);
    assert.equal(actual.pageCount, expected.pageCount);
    for (let page = 0; page < actual.pageCount; page++)
      assert.deepEqual(actual.getPage(page).evaluateDisplayList().glyphs, expected.getPage(page).evaluateDisplayList().glyphs);
  });
  for (const pageBreak of [false, true]) if (mode !== "libreoffice" || !pageBreak) it(`renders endnotes in reference order after the body (${mode}, pageBreak=${pageBreak})`, async () => {
    const {result, diagnostic, output} = await convert(mode, fixture("", pageBreak));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, pageBreak ? 2 : 1);
    assert.ok(pdf.getPage(0).extractText().includes("Result confirmed.i"));
    assert.ok(pdf.getPage(pageBreak ? 1 : 0).extractText().includes("Second finding.ii"));
    const last = pdf.getPage(pdf.pageCount - 1), text = last.extractText();
    assert.ok(text.includes("iEvidence verified by Ada."), text);
    assert.ok(text.includes("iiSecond evidence."), text);
    assert.ok(text.indexOf("iEvidence") < text.indexOf("iiSecond"), text);
    assert.ok(!text.includes("Unused note."));
    assert.ok(text.indexOf("Second finding.") < text.indexOf("iEvidence"));
    const glyphs = last.evaluateDisplayList().glyphs;
    const baselines = [...new Set(glyphs.filter(glyph => glyph.fontSize >= 10).map(glyph => glyph.baselineY))].sort((a, b) => b - a);
    assert.equal(baselines.length, pageBreak ? 3 : 4);
    assert.ok(baselines[0]! > 600 && baselines[0]! > baselines[1]!);
    for (let index = 0; index < pdf.pageCount - 1; index++) assert.ok(!pdf.getPage(index).extractText().includes("evidence"));
  });
  if (mode === "sync" || mode === "async") it(`groups endnotes after a column body (${mode})`, async () => {
    const {result, diagnostic, output} = await convert(mode, fixture("columns"));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const text = pdf.getPage(0).extractText();
    assert.ok(text.indexOf("Second finding.") < text.indexOf("iEvidence"), text);
    assert.ok(text.indexOf("iEvidence") < text.indexOf("iiSecond evidence."), text);
    assert.ok(!text.includes("Unused note."));
  });
  if (mode !== "libreoffice") it(`reuses matching markers for repeated endnote references (${mode})`, async () => {
    const {result, diagnostic, output} = await convert(mode, fixture("repeated"));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.fontSize < 8).map(glyph => glyph.unicode).join(""), "iiii");
    assert.equal(pdf.getPage(0).extractText().split("Evidence verified by Ada.").length - 1, 1);
  });
  if (mode !== "libreoffice") it(`does not add an endnote page without references (${mode})`, async () => {
    const {result, diagnostic, output} = await convert(mode, fixture("no-notes"));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    assert.ok(!pdf.getPage(0).extractText().includes("evidence"));
  });
  if (mode !== "libreoffice") it(`paginates long endnotes without losing their final text (${mode})`, async () => {
    const {result, diagnostic, output} = await convert(mode, fixture("long"));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.ok(pdf.pageCount > 2);
    const text = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).extractText()).join(" ").replaceAll("\n", " ");
    assert.equal(text.split("Long evidence.").length - 1, 24);
    assert.ok(text.includes("Final evidence.") && text.includes("iiSecond evidence."), text);
  });
  for (const problem of ["dangling", "missing-part", "missing-rels", "table", "field", "format", "nested", "duplicate", "external", "custom", "body-table", "custom-marker"])
  if (mode !== "libreoffice" || problem === "dangling") it(`rejects ${problem} endnotes atomically (${mode})`, async () => {
    const {result, diagnostic, output, previous} = await convert(mode, fixture(problem));
    assert.equal(result.exitCode, 1, diagnostic);
    assert.ok(diagnostic.toLowerCase().includes("endnote"), diagnostic);
    assert.deepEqual(output, previous);
  });
}

for (const mode of modes) if (mode !== "libreoffice") it(`preserves the supplied DOCX endnotes with alternate namespace prefixes (${mode})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/plain-endnotes.docx", import.meta.url)));
  const {result, diagnostic, output} = await convert(mode, input);
  assert.equal(result.exitCode, 0, diagnostic);
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  assert.ok(pdf.getPage(0).extractText().includes("Result confirmed.i"));
  assert.ok(pdf.getPage(0).extractText().includes("Second finding.ii"));
  assert.ok(pdf.getPage(0).extractText().includes("iEvidence verified by Ada."));
  assert.ok(pdf.getPage(0).extractText().includes("iiSecond independent source."));
});
for (const mode of ["soffice", "libreoffice"] as const) it(`enforces output budgets atomically with endnotes (${mode})`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const factory = mode === "soffice" ? createSofficeCommand : createLibreofficeCommand;
  await assert.rejects(async () => factory({limits: {maxOutputBytes: 64}}).execute({
    command: mode, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "/doc.docx"]),
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), {name: "RangeError", message: "Output byte limit exceeded"});
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
});
