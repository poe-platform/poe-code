import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString, PDFHexString} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-story-bookmark-links/reference.json" with {type: "json"};

const fixture = (kind: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-bookmark-links/${kind}.docx`, import.meta.url)));
function edit(source: Uint8Array, kind: string, external: boolean) {
  const entries = readZipArchiveEntries(source), encoder = new TextEncoder();
  const path = `word/parity-${kind}.xml`;
  const xml = new TextDecoder().decode(entries.get(path));
  entries.set(path, encoder.encode(xml.replace('w:anchor="Topic"', external ? 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="link"' : 'w:anchor="missing"')));
  if (external) entries.set(`word/_rels/parity-${kind}.xml.rels`, encoder.encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="https://example.test/topic"/></Relationships>'));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(source: Uint8Array, range?: string) {
  const fs = createMemoryFuseFileSystem(), original = source.slice();
  try {
    await writeFuseFile(fs, "/source.docx", source);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", range ? `pdf:writer_pdf_Export:${JSON.stringify({PageRange: range})}` : "pdf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(source, original);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["output", "source.docx"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["source.pdf"]);
    return await readFuseFile(fs, "/output/source.pdf");
  } finally {await fs.destroy();}
}

for (const expected of reference.cases) it(`links the recorded DOCX ${expected.kind} to a body bookmark on page two`, async () => {
  const source = fixture(expected.kind), output = await convert(source);
  const pdf = await PDFDocument.load(output), display = PdfDocument.load(output);
  const control = PdfDocument.load(await convert(edit(source, expected.kind, false)));
  assert.equal(pdf.getPageCount(), expected.pages.length);
  for (const [index, page] of pdf.getPages().entries()) {
    const recorded = expected.pages[index]!, body = display.getPage(index).evaluateDisplayList();
    assert.equal(body.glyphs.map(glyph => glyph.unicode).join(""), recorded.text);
    const unlinked = control.getPage(index).evaluateDisplayList();
    assert.equal(unlinked.annotations.length, 0);
    assert.deepEqual(body.glyphs, unlinked.glyphs, "bookmark links do not change visible text");
    const annotations = page.node.Annots()!;
    assert.equal(annotations.size(), recorded.links.length);
    const link = annotations.lookup(0, PDFDict), target = recorded.links[0]!;
    assert.equal(link.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
    const action = link.lookup(PDFName.of("A"), PDFDict);
    assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/GoTo");
    const destination = action.lookup(PDFName.of("D"), PDFArray);
    assert.equal(destination.get(0).toString(), pdf.getPage(target.page).ref.toString());
    assert.equal(destination.get(1).toString(), "/XYZ");
    assert.ok(Math.abs(destination.lookup(2, PDFNumber).asNumber() - target.destination[0]!) < 0.1);
    assert.ok(Math.abs(page.getHeight() - destination.lookup(3, PDFNumber).asNumber() - target.destination[1]!) < 0.1);
    const rect = link.lookup(PDFName.of("Rect"), PDFArray);
    for (let edge = 0; edge < 4; edge++) assert.ok(Math.abs(rect.lookup(edge, PDFNumber).asNumber() - target.rect[edge]!) < 1, `rectangle edge ${edge}`);
    const linked = body.glyphs.filter(glyph => {
      const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
      return x > rect.lookup(0, PDFNumber).asNumber() && x < rect.lookup(2, PDFNumber).asNumber()
        && y > rect.lookup(1, PDFNumber).asNumber() && y < rect.lookup(3, PDFNumber).asNumber();
    }).map(glyph => glyph.unicode).join("");
    assert.equal(linked, "Manual link", "only the authored hyperlink text is clickable");
  }
});

for (const kind of ["header", "footer"]) it(`preserves external DOCX ${kind} hyperlink relationships`, async () => {
  const pdf = await PDFDocument.load(await convert(edit(fixture(kind), kind, true)));
  assert.equal(pdf.getPageCount(), 2);
  for (const page of pdf.getPages()) {
    const links = page.node.Annots()!;
    assert.equal(links.size(), 1);
    const action = links.lookup(0, PDFDict).lookup(PDFName.of("A"), PDFDict);
    assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/URI");
    assert.equal(action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText(), "https://example.test/topic");
  }
});

for (const range of [undefined, "1", "2"]) it(`keeps body and story links on their selected pages (${range ?? "all"})`, async () => {
  const entries = readZipArchiveEntries(fixture("header")), encoder = new TextEncoder(), decoder = new TextDecoder();
  for (const name of ["word/document.xml", "word/parity-header.xml"])
    entries.set(name, encoder.encode(decoder.decode(entries.get(name)).replaceAll('"Topic"', '"é&amp;amp;topic"')));
  entries.set("word/document.xml", encoder.encode(decoder.decode(entries.get("word/document.xml"))
    .replace("<w:r>", '<w:hyperlink r:id="bodyLink"><w:r>').replace("</w:r>", "</w:r></w:hyperlink>")));
  entries.set("word/_rels/document.xml.rels", encoder.encode(decoder.decode(entries.get("word/_rels/document.xml.rels"))
    .replace("</Relationships>", '<Relationship Id="bodyLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="https://example.test/body"/></Relationships>')));
  const pdf = await PDFDocument.load(await convert(createStoredZipArchive(Object.fromEntries(entries)), range));
  assert.equal(pdf.getPageCount(), range ? 1 : 2);
  for (const [index, page] of pdf.getPages().entries()) {
    const links = page.node.Annots()!, hasBody = range !== "2" && index === 0, hasStory = range !== "1";
    assert.equal(links.size(), Number(hasBody) + Number(hasStory));
    if (hasBody) {
      const action = links.lookup(0, PDFDict).lookup(PDFName.of("A"), PDFDict);
      assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/URI");
      assert.equal(action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText(), "https://example.test/body");
    }
    if (hasStory) {
      const action = links.lookup(Number(hasBody), PDFDict).lookup(PDFName.of("A"), PDFDict);
      assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/GoTo");
      assert.equal(action.lookup(PDFName.of("D"), PDFArray).get(0).toString(), pdf.getPage(range === "2" ? 0 : 1).ref.toString());
    }
  }
});

for (const mode of ["cancel", "input-limit", "output-limit"] as const) it(`keeps story bookmark PDF output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel story bookmark PDF");
  const source = fixture("header"), previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/source.docx", source);
    await writeFuseFile(fs, "/source.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/source.docx"], {
      filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 100} : mode === "input-limit" ? {maxInputBytes: 100} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/source.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await fs.destroy();}
});
