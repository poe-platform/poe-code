import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeCli, runSofficeFileCli } from "./index.js";
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
function fixture(problem = "", crowded = false) {
  const ref = (id: number) => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`;
  const note = (id: number, text: string) => `<w:footnote w:id="${id}"><w:p><w:r><w:footnoteRef/><w:t>${text}</w:t></w:r></w:p></w:footnote>`;
  const entries: Record<string, string> = {
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${crowded ? p("Filler").repeat(36) : ""}<w:p><w:r><w:t>Result confirmed.</w:t></w:r>${ref(7)}</w:p><w:p><w:r><w:br w:type="page"/><w:t>Second result.</w:t></w:r>${ref(12)}</w:p><w:sectPr/></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="${r}/footnotes" Target="notes/footnotes1.xml"/></Relationships>`,
    "word/notes/footnotes1.xml": `<w:footnotes xmlns:w="${w}"><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>${note(7, "Evidence verified by Ada.")}${note(12, "Second evidence.")}</w:footnotes>`
  };
  if (problem === "dangling") entries["word/notes/footnotes1.xml"] = `<w:footnotes xmlns:w="${w}"/>`;
  if (problem === "missing-part") delete entries["word/notes/footnotes1.xml"];
  if (problem === "missing-rels") delete entries["word/_rels/document.xml.rels"];
  if (problem === "table" || problem === "field" || problem === "format") entries["word/notes/footnotes1.xml"] = entries["word/notes/footnotes1.xml"]!.replace("<w:footnoteRef/>", problem === "table" ? `<w:tbl>${p("Lost content")}</w:tbl><w:footnoteRef/>` : problem === "field" ? '<w:fldChar w:fldCharType="begin"/><w:footnoteRef/>' : '<w:rPr><w:rtl/></w:rPr><w:footnoteRef/>');
  if (problem === "overflow") entries["word/notes/footnotes1.xml"] = entries["word/notes/footnotes1.xml"]!.replace("Evidence verified by Ada.", "Long note ".repeat(10000));
  if (problem === "custom") entries["word/document.xml"] = entries["word/document.xml"]!.replace('<w:sectPr/>', '<w:sectPr><w:footnotePr><w:numFmt w:val="unknown"/></w:footnotePr></w:sectPr>');
  if (problem === "columns") entries["word/document.xml"] = entries["word/document.xml"]!.replace('<w:sectPr/>', '<w:sectPr><w:cols w:num="0"/></w:sectPr>');
  if (problem === "sections") entries["word/document.xml"] = entries["word/document.xml"]!.replace('<w:sectPr/>', '<w:p><w:pPr><w:sectPr/></w:pPr></w:p><w:sectPr/>');
  if (problem === "body-table") entries["word/document.xml"] = entries["word/document.xml"]!.replace('<w:body>', '<w:body><w:tbl><w:tr><w:tc>').replace('<w:sectPr/>', '</w:tc></w:tr></w:tbl><w:sectPr/>');
  if (problem === "no-marker") entries["word/notes/footnotes1.xml"] = entries["word/notes/footnotes1.xml"]!.replace("<w:footnoteRef/>", "");
  if (problem === "external") entries["word/_rels/document.xml.rels"] = entries["word/_rels/document.xml.rels"]!.replace('Target="notes/footnotes1.xml"', 'Target="https://example.com/notes.xml" TargetMode="External"');
  if (problem === "duplicate") entries["word/notes/footnotes1.xml"] = entries["word/notes/footnotes1.xml"]!.replace('w:id="12"', 'w:id="7"');
  if (problem === "paragraph-overflow") entries["word/document.xml"] = entries["word/document.xml"]!.replace("Result confirmed.", "Long paragraph ".repeat(1000));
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
  if (mode !== "libreoffice") it(`generates an omitted footnote marker without changing numbering or layout (${mode})`, async () => {
    const omitted = await convert(mode, fixture("no-marker"));
    const explicit = await convert(mode, fixture());
    assert.equal(omitted.result.exitCode, 0, omitted.diagnostic);
    assert.equal(explicit.result.exitCode, 0, explicit.diagnostic);
    const actual = PdfDocument.load(omitted.output), expected = PdfDocument.load(explicit.output);
    assert.equal(actual.pageCount, expected.pageCount);
    for (let page = 0; page < actual.pageCount; page++)
      assert.deepEqual(actual.getPage(page).evaluateDisplayList().glyphs, expected.getPage(page).evaluateDisplayList().glyphs);
  });
  for (const crowded of [false, true]) if (mode !== "libreoffice" || !crowded) it(`renders matching footnotes on their reference pages (${mode}, crowded=${crowded})`, async () => {
    const {result, diagnostic, output} = await convert(mode, fixture("", crowded));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, crowded ? 3 : 2);
    if (crowded) assert.ok(!pdf.getPage(0).extractText().includes("1"));
    for (let index = 0; index < 2; index++) {
      const page = pdf.getPage(index + (crowded ? 1 : 0)), text = page.extractText();
      const marker = String(index + 1);
      assert.ok(text.includes(index ? "Second result." : "Result confirmed."));
      assert.equal(text.split(marker).length - 1, 2, text);
      assert.ok(text.includes(index ? "Second evidence." : "Evidence verified by Ada."), text);
      assert.ok(!text.includes(index ? "Evidence verified by Ada." : "Second evidence."));
      const glyphs = page.evaluateDisplayList().glyphs;
      const note = glyphs.filter(glyph => glyph.baselineY < 100);
      assert.ok(note.length > 10);
      assert.ok(glyphs.filter(glyph => glyph.baselineY >= 100).every(glyph => glyph.bbox[1] > Math.max(...note.map(glyph => glyph.bbox[3]))));
    }
  });
  for (const problem of ["dangling", "missing-part", "missing-rels", "table", "field", "format", "overflow", "custom", "external", "duplicate", "paragraph-overflow", "columns", "sections", "body-table"])
  if (mode !== "libreoffice" || problem === "dangling") it(`rejects ${problem} footnotes atomically (${mode})`, async () => {
    const {result, diagnostic, output, previous} = await convert(mode, fixture(problem));
    assert.equal(result.exitCode, 1, diagnostic);
    assert.ok(diagnostic.toLowerCase().includes(problem === "columns" ? "column" : "footnote"), diagnostic);
    assert.deepEqual(output, previous);
  });
}

for (const mode of modes) {
  if (mode !== "libreoffice") it(`preserves the native DOCX footnote fixture (${mode})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/plain-footnote.docx", import.meta.url)));
    const {result, diagnostic, output} = await convert(mode, input);
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), text = page.extractText();
    assert.ok(text.includes("Result confirmed.1"), text);
    assert.ok(text.includes("1Evidence verified by Ada."), text);
    const baseline = Math.min(...page.evaluateDisplayList().glyphs.map(glyph => glyph.baselineY));
    assert.ok(baseline > 72 && baseline < 80);
  });
  if (mode !== "libreoffice") it(`keeps two notes below body and above a footer (${mode})`, async () => {
    const entries = readZipArchiveEntries(fixture()), decode = new TextDecoder(), encode = new TextEncoder();
    entries.set("word/document.xml", encode.encode(decode.decode(entries.get("word/document.xml")).replace('<w:br w:type="page"/>', '').replace('<w:sectPr/>', '<w:sectPr><w:footerReference w:type="default" w:id="footer"/></w:sectPr>')));
    entries.set("word/_rels/document.xml.rels", encode.encode(decode.decode(entries.get("word/_rels/document.xml.rels")).replace('</Relationships>', `<Relationship Id="footer" Type="${r}/footer" Target="footer.xml"/></Relationships>`)));
    entries.set("word/footer.xml", encode.encode(`<w:ftr xmlns:w="${w}">${p("Company footer")}</w:ftr>`));
    const {result, diagnostic, output} = await convert(mode, createStoredZipArchive(Object.fromEntries(entries)));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), text = page.extractText();
    for (const expected of ["1Evidence verified by Ada.", "2Second evidence.", "Company footer"]) assert.ok(text.includes(expected), text);
    const glyphs = page.evaluateDisplayList().glyphs;
    const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))].sort((a,b) => a-b);
    assert.ok(baselines[1]! - baselines[0]! >= 20);
    const firstNote = glyphs.filter(glyph => glyph.baselineY === baselines[2]);
    const secondNote = glyphs.filter(glyph => glyph.baselineY === baselines[1]);
    assert.ok(Math.min(...firstNote.map(glyph => glyph.bbox[1])) > Math.max(...secondNote.map(glyph => glyph.bbox[3])), "note lines do not overlap");
    assert.ok(baselines[3]! > baselines[2]! + 20);
  });
}
