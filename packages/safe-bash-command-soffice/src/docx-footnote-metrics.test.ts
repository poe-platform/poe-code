import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli, runSofficeCliSync } from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM (LibreOfficeDev 24.8.8.0.0),
// measured from the top of the 792pt page. No reference process runs in tests.
const cases = [
  ["docx-note-paragraph-next-footnote-plain", [691.6, 717.45]],
  ["docx-note-paragraph-next-footnote-line-auto", [645.35, 666.05, 686.75, 717.45]],
  ["docx-note-paragraph-next-footnote-line-exact", [652.2, 672.2, 692.2, 717.45]],
  ["docx-note-paragraph-next-footnote-line-min", [653.65, 673.65, 693.65, 717.45]],
  ["docx-note-paragraph-next-endnote-plain", [136.7, 162.55]],
  ["docx-note-paragraph-next-endnote-line-auto", [136.7, 157.4, 178.1, 208.8]],
  ["docx-note-paragraph-next-endnote-line-exact", [141.45, 161.45, 181.45, 206.7]],
  ["docx-note-paragraph-next-endnote-line-min", [142.9, 162.9, 182.9, 206.7]],
  ["docx-note-paragraph-style-footnote-line-auto", [645.35, 666.05, 686.75, 717.45]],
  ["docx-note-paragraph-style-footnote-line-exact", [652.2, 672.2, 692.2, 717.45]],
  ["docx-note-paragraph-style-footnote-line-min", [653.65, 673.65, 693.65, 717.45]],
  ["docx-note-paragraph-style-footnote-plain-long", [659.9, 675.75, 691.6, 717.45]],
  ["docx-note-paragraph-style-endnote-line-auto", [136.7, 157.4, 178.1, 208.8]],
  ["docx-note-paragraph-style-endnote-line-exact", [141.45, 161.45, 181.45, 206.7]],
  ["docx-note-paragraph-style-endnote-line-min", [142.9, 162.9, 182.9, 206.7]],
  ["docx-note-paragraph-style-endnote-plain-long", [136.7, 152.55, 168.4, 194.25]],
  ["docx-footnote-plain", [717.45]],
  ["docx-footnote-family-arial", [717.45]],
  ["docx-footnote-family-courier", [716.4]],
  ["docx-footnote-size24", [714.95]],
  ["docx-note-next-footnote-times", [717.4]],
  ["docx-note-next-footnote-inherited", [716.7]],
  ["docx-note-pagination-footnote-two", [691.6, 717.45]],
  ["docx-footnote-size-next-wrap-direct", [597.2, 621, 644.8, 668.6, 692.4, 716.2]],
  ["docx-footnote-size-next-wrap-inherited", [597.2, 621, 644.8, 668.6, 692.4, 716.2]],
  ["docx-endnote-size-next-wrap-direct", [142.35, 166.15, 189.95, 213.75, 237.55, 261.35]],
  ["docx-endnote-size-next-wrap-inherited", [142.35, 166.15, 189.95, 213.75, 237.55, 261.35]]
] as const;
// Keep every recorded metric on command; sample each layout mechanism on sync.
for (const mode of ["command", "sync"] as const) for (const [name, expected] of cases.filter(([name]) => mode === "command" || [
  "docx-footnote-family-courier", "docx-footnote-size24",
  "docx-note-paragraph-next-footnote-line-auto", "docx-note-paragraph-style-endnote-line-exact",
  "docx-note-paragraph-style-footnote-line-min", "docx-footnote-size-next-wrap-direct",
  "docx-endnote-size-next-wrap-inherited"
].includes(name)))
  it(`retains note font metrics and paragraph spacing: ${name} (${mode})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-footnote-metrics/${name}.docx`, import.meta.url)));
    const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, text = glyphs.map(g => g.unicode).join("");
    const start = name.includes("paragraph-") ? text.indexOf("Before", text.indexOf("Second body paragraph.") + 22)
      : text.indexOf(name.includes("wrap") ? "Large" : "FOOTNOTE");
    assert.ok(start > 0, text);
    const baselines = [...new Set(glyphs.slice(start).map(g => 792 - g.baselineY))];
    assert.equal(baselines.length, expected.length);
    for (const [index, baseline] of baselines.entries())
      assert.ok(Math.abs(baseline - expected[index]!) <= 0.1, `line ${index}: expected ${expected[index]}, got ${baseline}`);
    assert.ok(text.startsWith("Before 1after.Second body paragraph.") || text.startsWith("Before iafter.Second body paragraph."), text);
    assert.ok(Math.abs(792 - glyphs[0]!.baselineY - 83.25) <= 0.1);
    assert.ok(Math.abs(792 - glyphs[text.indexOf("Second")]!.baselineY - 109.1) <= 0.1);
  });

// Last-paragraph controls: auto trims only trailing leading, exact retains
// the bottom fifth of its box, and atLeast retains the natural font descent.
for (const [mode, inherited] of [["file", false], ["sync", true]] as const)
for (const [size, rule, line, expected] of [
  [8, "auto", 360, [690.7, 704.5, 718.3]],
  [24, "auto", 360, [632.1, 673.5, 714.9]],
  [8, "exact", 400, [676, 696, 716]],
  [24, "exact", 400, [676, 696, 716]],
  [8, "atLeast", 400, [678.3, 698.3, 718.3]],
  [24, "atLeast", 400, [659.7, 687.3, 714.9]]
] as const) it(`anchors the final footnote paragraph (${size}pt, ${rule}, ${inherited ? "inherited" : "direct"}, ${mode})`, async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const spacing = `<w:spacing w:line="${line}" w:lineRule="${rule}"/>`;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:footnoteReference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Note"><w:pPr>${spacing}</w:pPr></w:style></w:styles>`,
    "word/footnotes.xml": `<w:footnotes xmlns:w="${w}"><w:footnote w:id="1"><w:p><w:pPr>${inherited ? '<w:pStyle w:val="Note"/>' : spacing}</w:pPr><w:r><w:rPr><w:sz w:val="${size * 2}"/></w:rPr><w:footnoteRef/><w:t>First</w:t><w:br/><w:t>Second</w:t><w:br/><w:t>Last</w:t></w:r></w:p></w:footnote></w:footnotes>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), input);
  const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const text = glyphs.map(g => g.unicode).join("");
  const baselines = [...new Set(glyphs.slice(text.indexOf("First")).map(g => 792 - g.baselineY))];
  assert.equal(baselines.length, expected.length);
  for (const [index, baseline] of baselines.entries())
    assert.ok(Math.abs(baseline - expected[index]!) <= 0.1, `line ${index}: expected ${expected[index]}, got ${baseline}`);
});
