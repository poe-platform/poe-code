import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PDFDocument, PDFDict, PDFName, PDFRef, PDFString, PDFHexString} from "pdf-lib";
import {createMemoryFuseFileSystem, writeFuseFile, readFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import {RetainedPdf} from "./retained-pdf-storage.js";
import reference from "./fixtures/docx-shaped-links.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(parts: Record<string, string>, sync = false) {
  const input = createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, encode(text)])));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = sync ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return sync ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
  } finally {await fs.destroy();}
}

// Actual LibreOffice WASM 24.8.8, Matbee 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. One ordinary linked selection
// has one editable annotation. Font-dependent rectangle metrics remain separate.
for (const sync of [false, true]) for (const expected of reference)
it(`retains the recorded whole-link selection (${expected.id}, sync ${sync})`, async () => {
  const output = await convert(expected.parts, sync), pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, expected.pages);
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(g => g.unicode).join(""), expected.text);
  assert.deepEqual(display.glyphs.flatMap(g => [...g.unicode].map(c => [c, g.fontName, g.fontSize])),
    expected.characters.map(([c, font, size]) => [c, font === "Carlito" ? "Carlito-Regular" : font, size]));
  assert.deepEqual(display.annotations.map(a => a.uri), expected.links.map(a => a.uri));
  const independent = await PDFDocument.load(output), annotations = independent.getPage(0).node.Annots()!;
  assert.equal(annotations.size(), expected.links.length);
  assert.ok(annotations.get(0) instanceof PDFRef, "link remains an independently editable object");
  assert.equal(annotations.lookup(0, PDFDict).lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
  for (const glyph of display.glyphs) {
    const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
    assert.ok(display.annotations.some(a => x >= a.rect[0] && x <= a.rect[2] && y >= a.rect[1] && y <= a.rect[3]));
  }
  const unlinked = {...expected.parts, "word/document.xml": expected.parts["word/document.xml"].replace('<w:hyperlink r:id="link">', "").replace("</w:hyperlink>", "")};
  const control = PdfDocument.load(await convert(unlinked, sync));
  assert.deepEqual(display.glyphs, control.getPage(0).evaluateDisplayList().glyphs, "link metadata leaves exact glyph painting unchanged");
});

for (const transition of [false, true]) it(`coalesces a retained line across bounded shaping windows (transition ${transition})`, async t => {
  const base = reference[0]!, parts: Record<string, string> = {...base.parts};
  const run = (value: string) => `<w:r><w:rPr><w:sz w:val="4"/><w:w w:val="1"/></w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
  const link = (id: string, value: string) => `<w:hyperlink r:id="${id}">${run(value)}</w:hyperlink>`;
  const prefix = "A".repeat(4093) + " ", first = "office ".repeat(1800), second = "ﬁ fi ﬃ ffi after";
  const body = transition ? run(prefix) + link("link", first) + run(" gap ") + link("next", second)
    : link("link", prefix + first + second);
  parts["word/document.xml"] = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${body}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`;
  parts["word/_rels/document.xml.rels"] = parts["word/_rels/document.xml.rels"]!.replace("</Relationships>", '<Relationship Id="next" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/next" TargetMode="External"/></Relationships>');
  const shapedLine = RetainedPdf.prototype.shapedLine;
  let segments = 0;
  t.mock.method(RetainedPdf.prototype, "shapedLine", async function(this: RetainedPdf, ...args: Parameters<typeof shapedLine>) {
    assert.ok(encode(args[0].text).length <= 16384);
    assert.ok(args[0].glyphs.length <= 16384);
    segments++;
    return shapedLine.apply(this, args);
  });
  const pdf = PdfDocument.load(await convert(parts));
  assert.equal(pdf.pageCount, 1);
  assert.ok(segments > 1, "exercise more than one bounded paint segment");
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(new Set(display.glyphs.map(g => g.baselineY)).size, 1);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), prefix + first + (transition ? " gap " : "") + second);
  assert.deepEqual(display.annotations.map(a => a.uri), transition ? [base.links[0]!.uri, "https://example.org/next"] : [base.links[0]!.uri]);
  const linked = display.glyphs.filter(g => {
    const x = (g.bbox[0] + g.bbox[2]) / 2, y = (g.bbox[1] + g.bbox[3]) / 2;
    return display.annotations.some(a => x > a.rect[0] && x < a.rect[2] && y > a.rect[1] && y < a.rect[3]);
  }).map(g => g.unicode).join("");
  assert.equal(linked.replaceAll(" ", ""), (transition ? first + second : prefix + first + second).replaceAll(" ", ""));
});

it("keeps separated selections editable through expansion and literal ligatures", async () => {
  const base = reference[0]!, parts: Record<string, string> = {...base.parts};
  const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
  const body = run("Before ") + `<w:hyperlink r:id="link">${run("ﬃ", "<w:smallCaps/>")}</w:hyperlink>`
    + run(" after ") + `<w:hyperlink r:id="link">${run("office")}</w:hyperlink>`
    + `<w:hyperlink r:id="next">${run("ﬃ fi")}</w:hyperlink>` + run(" tail");
  parts["word/document.xml"] = parts["word/document.xml"]!.replace('<w:hyperlink r:id="link"><w:r><w:rPr></w:rPr><w:t xml:space="preserve">office staff</w:t></w:r></w:hyperlink>', body);
  parts["word/_rels/document.xml.rels"] = parts["word/_rels/document.xml.rels"]!.replace("</Relationships>", '<Relationship Id="next" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/next" TargetMode="External"/></Relationships>');
  const output = await convert(parts), display = PdfDocument.load(output).getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "Before FFI after officeﬃ fi tail");
  assert.deepEqual(display.annotations.map(a => a.uri), [base.links[0]!.uri, base.links[0]!.uri, "https://example.org/next"]);
  const labels = display.annotations.map(a => display.glyphs.filter(g => {
    const x = (g.bbox[0] + g.bbox[2]) / 2, y = (g.bbox[1] + g.bbox[3]) / 2;
    return x > a.rect[0] && x < a.rect[2] && y > a.rect[1] && y < a.rect[3];
  }).map(g => g.unicode).join(""));
  assert.deepEqual(labels, ["FFI", "office", "ﬃ fi"]);
  const pdf = await PDFDocument.load(output), annotations = pdf.getPage(0).node.Annots()!;
  assert.equal(new Set(Array.from({length: annotations.size()}, (_, i) => annotations.get(i).toString())).size, 3);
  const first = annotations.get(0);
  assert.ok(first instanceof PDFRef);
  const edited = annotations.lookup(0, PDFDict).clone(), action = edited.lookup(PDFName.of("A"), PDFDict).clone();
  action.set(PDFName.of("URI"), PDFString.of("https://example.org/edited")); edited.set(PDFName.of("A"), action);
  pdf.context.assign(first, edited);
  const bytes = await pdf.save(), reopened = await PDFDocument.load(bytes), after = reopened.getPage(0).node.Annots()!;
  assert.deepEqual(Array.from({length: after.size()}, (_, i) => after.lookup(i, PDFDict).lookup(PDFName.of("A"), PDFDict)
    .lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText()), ["https://example.org/edited", base.links[0]!.uri, "https://example.org/next"]);
  assert.deepEqual(PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs, display.glyphs);
});
