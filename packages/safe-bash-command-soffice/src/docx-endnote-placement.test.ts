import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r>${text}</w:r></w:p>`;
const reference = (id: number) => `<w:t>Body ${id}.</w:t><w:endnoteReference w:id="${id}"/>`;
const position = (value: string) => `<w:endnotePr><w:pos w:val="${value}"/></w:endnotePr>`;
function document(body: string, notes: string, settings = "", styles = "") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${body}</w:body></w:document>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/></Relationships>',
    "word/endnotes.xml": `<w:endnotes xmlns:w="${w}">${notes}</w:endnotes>`,
    "word/settings.xml": `<w:settings xmlns:w="${w}">${settings}</w:settings>`,
    ...(styles ? {"word/styles.xml": `<w:styles xmlns:w="${w}">${styles}</w:styles>`} : {})
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
}
const note = (id: number, text = `<w:endnoteRef/><w:t>Note ${id}.</w:t>`, properties = "") => `<w:endnote w:id="${id}">${paragraph(text, properties)}</w:endnote>`;

for (const mode of ["sync", "command"] as const) {
  async function convert(input: Uint8Array) {
    const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let diagnostic = "";
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
      assert.equal(Buffer.compare(mode === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"), original), 0);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), mode === "sync" ? ["input.docx"] : ["input.docx", "input.pdf"]);
      return PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    } finally { await fs.destroy(); }
  }

  it(`keeps the supplied ordinary endnote below both body paragraphs on one page (${mode})`, async () => {
    const pdf = await convert(readFileSync(new URL("./fixtures/endnote-placement.docx", import.meta.url)));
    // Recorded LibreOffice WASM control has one page, with the endnote after both body paragraphs.
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), text = page.extractText().replaceAll("[", "").replaceAll("]", "");
    assert.ok(text.includes("Before i") && text.includes("after."), text);
    assert.ok(text.indexOf("Second body paragraph.") < text.indexOf("iENDNOTE MARKER"), text);
    const baselines = [...new Set(page.evaluateDisplayList().glyphs.filter(glyph => glyph.fontSize >= 10).map(glyph => glyph.baselineY))];
    assert.equal(baselines.length, 3);
    assert.ok(baselines[0]! > baselines[1]! && baselines[1]! > baselines[2]!);
  });

  // Recorded LibreOffice WASM baselines, in points from the top of the page.
  for (const [fixture, baselines] of [
    ["", [136.70]], ["-after0", [136.70]], ["-after24", [136.70]],
    ["-two", [162.55, 188.40]], ["-note9", [136.70]], ["-note18", [142.35]],
    ["-body-break", [110.85]]
  ] as const) it(`matches the supplied endnote area placement${fixture} (${mode})`, async () => {
    const pdf = await convert(readFileSync(new URL(`./fixtures/endnote-placement${fixture}.docx`, import.meta.url)));
    assert.equal(pdf.pageCount, fixture === "-body-break" ? 2 : 1);
    const page = pdf.getPage(pdf.pageCount - 1), glyphs = page.evaluateDisplayList().glyphs;
    const text = glyphs.map(glyph => glyph.unicode).join("");
    for (const [index, label] of ["ENDNOTE MARKER", "SECOND NOTE"].slice(0, baselines.length).entries()) {
      const start = text.indexOf(label);
      assert.ok(start >= 0, text);
      const actual = page.height - glyphs[start]!.baselineY;
      assert.ok(Math.abs(actual - baselines[index]!) < 0.06, `${label}: ${actual} vs ${baselines[index]}`);
    }
  });

  // One-line body labels are shortened; paragraph styles and recorded geometry stay the same.
  it(`does not append a blank page after an overflowing body and endnote (${mode})`, async () => {
    const pdf = await convert(readFileSync(new URL("./fixtures/endnote-placement-overflow.docx", import.meta.url)));
    assert.equal(pdf.pageCount, 3);
    for (let index = 0; index < pdf.pageCount; index++) assert.ok(pdf.getPage(index).extractText().trim());
    const last = pdf.getPage(2), glyphs = last.evaluateDisplayList().glyphs;
    const text = glyphs.map(glyph => glyph.unicode).join("");
    const start = text.indexOf("ENDNOTE MARKER");
    assert.ok(start >= 0, text);
    assert.ok(Math.abs(last.height - glyphs[start]!.baselineY - 705.4) < 0.06);
  });

  for (const [size, expected] of [[12, 110.85], [18, 117.75]] as const) it(`uses the ${size}pt default paragraph font for endnote separation (${mode})`, async () => {
    const styles = `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="${size * 2}"/></w:rPr></w:style>`;
    const properties = '<w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr>';
    const pdf = await convert(document(paragraph(properties + reference(1), '<w:spacing w:after="0"/>') + '<w:sectPr><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr>', note(1, properties + '<w:endnoteRef/><w:t>Note 1.</w:t>'), "", styles));
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    const noteStart = glyphs.find(glyph => glyph.unicode === "N")!;
    assert.equal(pdf.pageCount, 1);
    assert.ok(Math.abs(page.height - noteStart.baselineY - expected) < 0.06, `${page.height - noteStart.baselineY} vs ${expected}`);
  });

  it(`retains spacing between paragraphs within a note and between notes (${mode})`, async () => {
    const first = `<w:endnote w:id="1">${paragraph('<w:endnoteRef/><w:t>First paragraph.</w:t>', '<w:spacing w:after="120" w:line="480"/>')}${paragraph('<w:t>Continuation.</w:t>', '<w:spacing w:before="240" w:after="80"/>')}</w:endnote>`;
    const pdf = await convert(document(paragraph(reference(1) + reference(2)) + "<w:sectPr/>", first + note(2)));
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    const control = await convert(document(paragraph(reference(1) + reference(2)) + "<w:sectPr/>",
      `<w:endnote w:id="1">${paragraph('<w:endnoteRef/><w:t>First paragraph.</w:t>')}${paragraph('<w:t>Continuation.</w:t>')}</w:endnote>` + note(2)));
    const y = (label: string, source = glyphs) => {
      const content = source.map(glyph => glyph.unicode).join("");
      const offset = content.indexOf(label);
      assert.ok(offset >= 0, content);
      return source[offset]!.baselineY;
    };
    const controlGlyphs = control.getPage(0).evaluateDisplayList().glyphs;
    const natural = y("First paragraph.", controlGlyphs) - y("Continuation.", controlGlyphs);
    assert.equal(pdf.pageCount, 1);
    assert.ok(Math.abs(y("First paragraph.") - y("Continuation.") - natural * 2 - 12) < 0.06);
    assert.ok(Math.abs(y("Continuation.") - y("Note 2.") - natural - 4) < 0.06);
  });

  for (const placement of ["docEnd", "sectEnd"]) for (const owner of ["settings", "section"]) {
    it(`honors ${owner} ${placement} placement across sections (${mode})`, async () => {
      const properties = owner === "section" ? position(placement) : "";
      const body = paragraph(reference(12), `<w:sectPr>${properties}</w:sectPr>`) + paragraph(reference(7)) + `<w:sectPr>${properties}</w:sectPr>`;
      const pdf = await convert(document(body, note(7) + note(12), owner === "settings" ? position(placement) : position("docEnd")));
      assert.equal(pdf.pageCount, 2);
      const first = pdf.getPage(0).extractText().replaceAll("[", "").replaceAll("]", ""), second = pdf.getPage(1).extractText().replaceAll("[", "").replaceAll("]", "");
      assert.ok(first.includes("Body 12.i") && second.includes("Body 7.ii"));
      assert.equal(first.includes("iNote 12."), placement === "sectEnd");
      assert.equal(second.includes("iNote 12."), placement === "docEnd");
      assert.ok(second.includes("iiNote 7."));
      if (placement === "docEnd") assert.ok(second.indexOf("Body 7.") < second.indexOf("iNote 12.") && second.indexOf("iNote 12.") < second.indexOf("iiNote 7."));
    });
  }

  for (const enabled of [true, false]) it(`honors endnote pageBreakBefore=${enabled} (${mode})`, async () => {
    const pdf = await convert(document(paragraph(reference(1)) + "<w:sectPr/>", note(1, undefined, `<w:pageBreakBefore w:val="${enabled ? 1 : 0}"/>`)));
    assert.equal(pdf.pageCount, enabled ? 2 : 1);
    assert.ok(pdf.getPage(pdf.pageCount - 1).extractText().replaceAll("[", "").replaceAll("]", "").includes("iNote 1."));
    assert.equal(pdf.getPage(0).extractText().replaceAll("[", "").replaceAll("]", "").includes("Note 1."), !enabled);
  });

  it(`keeps an authored page break inside an endnote (${mode})`, async () => {
    const pdf = await convert(document(paragraph(reference(1)) + "<w:sectPr/>", note(1, '<w:endnoteRef/><w:t>Before break.</w:t><w:br w:type="page"/><w:t>After break.</w:t>')));
    assert.equal(pdf.pageCount, 2);
    assert.ok(pdf.getPage(0).extractText().replaceAll("[", "").replaceAll("]", "").includes("iBefore break."));
    assert.ok(!pdf.getPage(0).extractText().replaceAll("[", "").replaceAll("]", "").includes("After break."));
    assert.equal(pdf.getPage(1).extractText().replaceAll("[", "").replaceAll("]", "").trim(), "After break.");
  });

  it(`preserves note fonts through a leading and an internal page break (${mode})`, async () => {
    const contents = '<w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr><w:br w:type="page"/><w:endnoteRef/><w:t>First note line.</w:t><w:br w:type="page"/><w:t>Continuation.</w:t>';
    const pdf = await convert(document(paragraph(reference(1)) + "<w:sectPr/>", note(1, contents)));
    assert.equal(pdf.pageCount, 3);
    assert.equal(pdf.getPage(0).extractText().replaceAll("[", "").replaceAll("]", "").trim(), "Body 1.i");
    assert.equal(pdf.getPage(1).extractText().replaceAll("[", "").replaceAll("]", "").trim(), "iFirst note line.");
    assert.equal(pdf.getPage(2).extractText().replaceAll("[", "").replaceAll("]", "").trim(), "Continuation.");
    const glyphs = pdf.getPage(2).evaluateDisplayList().glyphs;
    assert.ok(glyphs.length && glyphs.every(glyph => glyph.fontName === "LiberationMono"));
  });

  it(`keeps document-end notes pending through a section-end collection (${mode})`, async () => {
    const body = paragraph(reference(12), `<w:sectPr>${position("docEnd")}</w:sectPr>`) +
      paragraph(reference(7), `<w:sectPr>${position("sectEnd")}</w:sectPr>`) +
      paragraph('<w:t>Final section.</w:t><w:endnoteReference w:id="12"/>') + '<w:sectPr><w:pgMar w:left="2880"/></w:sectPr>';
    const pdf = await convert(document(body, note(7) + note(12)));
    assert.equal(pdf.pageCount, 3);
    assert.ok(!pdf.getPage(0).extractText().replaceAll("[", "").replaceAll("]", "").includes("Note"));
    assert.ok(pdf.getPage(1).extractText().replaceAll("[", "").replaceAll("]", "").includes("iiNote 7."));
    const last = pdf.getPage(2), text = last.extractText().replaceAll("[", "").replaceAll("]", "");
    assert.ok(text.includes("Final section.i") && text.includes("iNote 12."));
    assert.ok(!text.includes("Note 7."));
    assert.ok(last.evaluateDisplayList().glyphs.every(glyph => glyph.bbox[0] >= 143));
  });

  it(`moves an endnote to the next page only when body text fills the page (${mode})`, async () => {
    const body = paragraph(reference(1)) + paragraph('<w:t>Body filler.</w:t>').repeat(5);
    const pdf = await convert(document(body + '<w:sectPr><w:pgSz w:w="12240" w:h="4000"/><w:pgMar w:top="1000" w:bottom="1000"/></w:sectPr>', note(1)));
    assert.equal(pdf.pageCount, 2);
    assert.ok(pdf.getPage(0).extractText().replaceAll("[", "").replaceAll("]", "").includes("Body filler."));
    assert.ok(!pdf.getPage(0).extractText().replaceAll("[", "").replaceAll("]", "").includes("Note 1."));
    assert.equal(pdf.getPage(1).extractText().replaceAll("[", "").replaceAll("]", "").trim(), "iNote 1.");
    assert.equal(pdf.getPage(1).height, pdf.getPage(0).height);
    assert.ok(Math.abs(pdf.getPage(1).height - 200) < 0.02);
  });
}
