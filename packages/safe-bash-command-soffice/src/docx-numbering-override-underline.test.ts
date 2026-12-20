import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {parseXml} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {openRetainedXml} from "@poe-code/office-xml";
import {DocxNumbering} from "./retained-docx-numbering.js";
import {docxNumbering} from "./docx-numbering.js";
import {OfficeXml} from "./retained-office-xml.js";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

// Recorded converter 2.7.2 / LibreOfficeDev WASM 24.8.8.0.0:
// Abstract single/double owns the 90.1–115.3 strokes across nested level overrides.
// Abstract none has no stroke, including when the instance requests single/double.
// The absent-abstract case and dotted reader checks additionally protect the
// character-property lookup in Writer NumberingManager::CreateNumberingRules.
// All inputs explicitly start at one and use space suffixes.
const parts = {
  "word/document.xml": "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p><w:pPr><w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"1\"/></w:numPr></w:pPr><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:pgSz w:w=\"12240\" w:h=\"15840\"/><w:pgMar w:top=\"1440\" w:left=\"1440\" w:right=\"1440\" w:bottom=\"1440\"/></w:sectPr></w:body></w:document>",
  "word/styles.xml": "<w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii=\"Arial\" w:hAnsi=\"Arial\"/><w:sz w:val=\"24\"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>",
  "[Content_Types].xml": "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/><Override PartName=\"/word/numbering.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml\"/></Types>",
  "_rels/.rels": "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>",
  "word/_rels/document.xml.rels": "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rIdStyles\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/><Relationship Id=\"rIdNumbering\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering\" Target=\"numbering.xml\"/></Relationships>"
};
const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
function document(abstract: string, override: string) {
  const level = (underline: string) => `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1)"/><w:suff w:val="space"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="28"/>${underline === "absent" ? "" : `<w:u w:val="${underline}"/>`}</w:rPr></w:lvl>`;
  const numbering = `<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="singleLevel"/>${level(abstract)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/>${override === "no-level" ? "" : level(override)}</w:lvlOverride></w:num></w:numbering>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({...parts, "word/numbering.xml": numbering}).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}

for (const route of ["command", "sync"] as const)
for (const [abstract, override] of [
  ...["single", "double"].flatMap(style => [style, "none"].flatMap(abstract =>
    [style, "none", "absent", "no-level"].map(override => [abstract, override] as const))),
  ["absent", "double"]
] as const)
it(`retains recorded abstract ${abstract} underline with instance ${override} (${route})`, async () => {
  const input = document(abstract, override), original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.docx", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(files.get("/input.docx"), original);
    output = files.get("/output/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const read = fs.read.bind(fs), write = fs.write!.bind(fs);
      fs.read = async (...args) => {assert.ok(args[3] <= 16384); return read(...args);};
      fs.write = async (...args) => {assert.ok(args[3].length <= 16384); return write(...args);};
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      fs.read = read; fs.write = write;
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "output"]);
      output = await readFuseFile(fs, "/output/input.pdf");
    } finally {await fs.destroy();}
  }
  assert.deepEqual(input, original);
  const pdf = PdfDocument.load(output), page = pdf.getPage(0);
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], [612, 792]);
  const display = page.evaluateDisplayList(), glyphs = display.glyphs.filter(glyph => glyph.unicode.trim());
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "1)Body");
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontName, index < 2 ? "LiberationMono" : "LiberationSans");
    assert.equal(glyph.fontSize, index < 2 ? 14 : 12);
    assert.ok(Math.abs(glyph.matrix[4] - [90.1, 98.5, 115.3, 123.292, 129.964, 136.636][index]!) < 0.001);
    assert.ok(Math.abs(glyph.baselineY - 708.35) < 0.001);
  }
  const lines = abstract === "double" ? [706.75, 704.95] : abstract === "single" ? [706.15] : [];
  assert.equal(display.paths.length, lines.length);
  for (const [index, path] of display.paths.entries()) {
    const [start, end] = path.segments;
    assert.equal(path.segments.length, 2);
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(start.x - 90.1) < 0.001);
    assert.ok(Math.abs(end.x - 115.3) < 0.001);
    assert.ok(Math.abs(start.y - lines[index]!) < 0.001);
    assert.equal(end.y, start.y);
    assert.equal(path.strokeWidth, abstract === "double" ? 0.6 : 1);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
  }
});

for (const underline of ["single", "double"] as const)
for (const failure of ["input limit", "output limit", "cancel numbering", "cancel publication"] as const)
it(`keeps overridden ${underline} underline output atomic on ${failure}`, async t => {
  const input = document(underline, "none"), saved = new TextEncoder().encode("saved PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  let cancelled = false;
  if (failure === "cancel numbering") {
    const attribute = OfficeXml.prototype.attribute;
    t.mock.method(OfficeXml.prototype, "attribute", async function(this: OfficeXml, ...args: Parameters<typeof attribute>) {
      const value = await attribute.apply(this, args);
      if (await this.name(args[0].name) === "u") {cancelled = true; controller.abort(reason);}
      return value;
    });
  }
  if (failure === "cancel publication") {
    const publish = fs.publish!.bind(fs);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384);
        cancelled = true; controller.abort(reason);
        yield bytes;
      }
    })(), options);
  }
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    await assert.rejects(async () => createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure.endsWith("limit") ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === reason);
    if (failure.startsWith("cancel")) assert.equal(cancelled, true);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const [underline, kind] of [["single", 1], ["double", 2], ["dotted", 5]] as const)
for (const reader of ["buffered", "retained"])
it(`preserves the authored override and parsed source while selecting ${underline} underline (${reader})`, async () => {
  const abstract = `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:rPr><w:u w:val="${underline}"/><w:b/></w:rPr></w:lvl>`;
  const paragraph = `<w:p ${namespace}><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:p>`;
  for (const properties of ['<w:rPr><w:u w:val="none"/><w:color w:val="FF0000"/><w:sz w:val="28"/><w:i/></w:rPr>', ""]) {
    const numbering = `<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1">${abstract}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="9"/><w:lvl w:ilvl="0"><w:start w:val="4"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%1)"/><w:suff w:val="space"/>${properties}</w:lvl></w:lvlOverride></w:num></w:numbering>`;
    if (reader === "retained") {
      const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
      const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
      const xml = await openRetainedXml(toByteSource(`<root>${numbering}${paragraph}</root>`), {signal, workingStorage: {fs, directory: "/"}});
      try {
        const indexed = new OfficeXml(xml, storage, signal);
        await indexed.retain();
        const next = new DocxNumbering(indexed, storage, signal);
        await next.retain();
        const element = (await indexed.elements(0, indexed.count, ["p"]).next()).value;
        assert.ok(element);
        for (const [number, marker] of [[9, "IX)"], [10, "X)"]] as const) {
          const result = (await next.next(indexed, element, true))!;
          assert.equal(result.number, number);
          assert.equal(result.marker, marker);
          assert.equal(result.suffix, " ");
          assert.equal(result.underline, kind);
          assert.equal(result.bold, undefined);
          assert.equal(result.italic, properties ? true : undefined);
          assert.equal(result.color, properties ? "FF0000" : undefined);
          assert.equal(result.size, properties ? 14 : undefined);
        }
      } finally {await xml.close(); await storage.close();}
      assert.deepEqual(await readFuseDirectory(fs, "/"), []);
      await fs.destroy();
      continue;
    }
    const root = parseXml(numbering);
    const original = structuredClone(root), next = docxNumbering(root, undefined);
    for (const marker of ["IX)", "X)"]) {
      const result = next(parseXml(paragraph))!;
      assert.equal(result.marker, marker);
      assert.equal(result.suffix, " ");
      const style = result.definition.children.find(child => child.localName === "rPr")!;
      assert.equal(style.children.find(child => child.localName === "u")!.attributes.find(attribute => attribute.localName === "val")!.value, underline);
      assert.deepEqual(style.children.filter(child => child.localName !== "u"), properties ? parseXml(properties.replace("<w:rPr>", `<w:rPr ${namespace}>`)).children.filter(child => child.localName !== "u") : []);
    }
    assert.deepEqual(root, original);
  }
});
