import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { OfficeXml } from "./retained-office-xml.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(decoration: string, suffix: string, body = "<w:r><w:t>Body</w:t></w:r>") {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "[Content_Types].xml": encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'),
    "_rels/.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>'),
    "word/document.xml": encode(`<w:document ${namespace}><w:body><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${body}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${namespace}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="9"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1)"/><w:suff w:val="${suffix}"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="28"/><w:u w:val="${decoration}"/></w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`)
  });
}

async function convert(input: Uint8Array, route: "sync" | "command") {
  const original = input.slice(), files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args); };
    fs.write = async (...args) => { assert.ok(args[3].length <= 16384, "bounded backing writes"); return write(...args); };
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "sync" ? ["doc.docx"] : ["doc.docx", "doc.pdf"]);
    const pdf = await PdfDocument.load(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    return page.evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded actual LibreOfficeDev 24.8.8.0.0 WASM, converter 2.7.2.
// The XML parts above match the twelve recorded documents. No oracle runs here.
// All glyphs share baseline 708.35; 9) is LiberationMono 14, Body LiberationSans 12.
const recorded = {
  space: {body: [115.3, 123.292, 129.964, 136.636], straightWidth: 25.2},
  nothing: {body: [106.9, 114.892, 121.564, 128.236], straightWidth: 16.8},
  tab: {body: [108.1, 116.092, 122.764, 129.436], straightWidth: 16.8}
};
for (const route of ["sync", "command"] as const) for (const suffix of ["space", "nothing", "tab"] as const)
  for (const decoration of ["none", "single", "double", "words"]) it(`keeps generated numbering ${decoration} ${suffix} paint within its recorded extent (${route})`, async () => {
    const {glyphs, paths} = await convert(document(decoration, suffix), route);
    const visible = glyphs.filter(glyph => glyph.unicode.trim());
    assert.equal(visible.map(glyph => glyph.unicode).join(""), "9)Body");
    const positions = [90.1, 98.5, ...recorded[suffix].body];
    for (const [index, glyph] of visible.entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - positions[index]!) < 0.001, `glyph ${index} x`);
      assert.ok(Math.abs(glyph.baselineY - 708.35) < 0.001);
      assert.equal(glyph.fontSize, index < 2 ? 14 : 12);
      assert.equal(glyph.fontName, index < 2 ? "LiberationMono" : "LiberationSans");
    }
    const ys = decoration === "none" ? [] : decoration === "double" ? [706.75, 704.95] : [706.15];
    const strokes = paths.map(path => {
      const [start, end] = path.segments;
      assert.equal(path.segments.length, 2);
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(ys.some(y => Math.abs(start.y - y) < 0.001));
      assert.equal(start.y, end.y);
      assert.equal(path.strokeWidth, decoration === "double" ? 0.6 : 1);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      if (suffix === "tab") assert.ok(end.x < 107, "recorded gap to body at 108.1 stays unpainted");
      return {start: start.x, end: end.x, y: start.y};
    });
    assert.equal(strokes.length === 0, decoration === "none");
    // Buffered double/words paint may split at glyph boundaries. Compare complete
    // contiguous coverage, including absence of any extra suffix/body segment.
    for (const y of ys) {
      const line = strokes.filter(stroke => Math.abs(stroke.y - y) < 0.001).sort((a, b) => a.start - b.start);
      assert.ok(line.length > 0);
      const start = line[0]!.start;
      let end = start;
      for (const stroke of line) {
        assert.ok(Math.abs(stroke.start - end) < 0.001, "no hole or overlapping stroke");
        end = stroke.end;
      }
      assert.ok(Math.abs(end - start - (decoration === "words" ? 16.8 : recorded[suffix].straightWidth)) < 0.001);
      // The marker keeps its own local paint origin even before a generated tab.
      assert.ok(Math.abs(start - 90.1) < 0.001, `recorded marker origin: ${start}`);
    }
  });

for (const route of ["sync", "command"] as const) for (const decoration of ["single", "double", "words"])
  it(`preserves authored ${decoration} tabs after the generated suffix (${route})`, async () => {
    const body = (underline: string) => `<w:r><w:rPr><w:u w:val="${underline}"/></w:rPr><w:t>A</w:t><w:tab/><w:t>B</w:t></w:r>`;
    const page = await convert(document("single", "tab", body(decoration)), route);
    const control = await convert(document("none", "tab", body(decoration)), route);
    assert.deepEqual(page.glyphs, control.glyphs, "authored and generated tabs retain their advances");
    const a = page.glyphs.find(glyph => glyph.unicode === "A")!;
    const b = page.glyphs.find(glyph => glyph.unicode === "B")!;
    assert.equal(a.matrix[4], 108.1);
    assert.equal(b.matrix[4], 143, "authored tab uses the missing-settings grid after the generated suffix");
    const bodyPaths = page.paths.filter(path => {
      const start = path.segments[0];
      return start?.kind === "move" && start.x >= 108;
    });
    assert.ok(control.paths.length > 0);
    assert.deepEqual(bodyPaths, control.paths, "generated label decoration preserves authored body paint");
    // Keep authored body paint exactly at its unchanged-source coordinates.
    const ys = decoration === "double" ? [707.45, 706.15] : [707.05];
    assert.equal(bodyPaths.length, 2 * ys.length);
    for (const [index, path] of bodyPaths.entries()) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      const x = index < ys.length ? 108 : 142.9;
      assert.ok(Math.abs(start.x - x) < 0.001);
      assert.ok(Math.abs(end.x - x - 7.992) < 0.001);
      assert.ok(Math.abs(start.y - ys[index % ys.length]!) < 0.001);
      assert.equal(start.y, end.y);
      assert.equal(path.strokeWidth, decoration === "double" ? 0.4 : 0.6);
    }
    const marker = page.paths.filter(path => {
      const start = path.segments[0];
      return start?.kind === "move" && start.x < 108;
    });
    assert.equal(marker.length, 1);
    const [start, end] = marker[0]!.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(start.x - 90.1) < 0.001, "authored tabs do not disable the marker's local origin");
    assert.ok(Math.abs(end.x - 106.9) < 0.001);
  });

for (const failure of ["input limit", "output limit", "cancel"] as const)
  it(`keeps generated-tab conversion atomic on ${failure}`, async t => {
    const input = document("double", "tab"), previous = encode("saved PDF"), fs = createMemoryFuseFileSystem();
    const controller = new AbortController(), reason = new Error("cancel generated numbering");
    let cancelled = false;
    if (failure === "cancel") {
      const attribute = OfficeXml.prototype.attribute;
      t.mock.method(OfficeXml.prototype, "attribute", async function (this: OfficeXml, ...args: Parameters<typeof attribute>) {
        const result = await attribute.apply(this, args);
        if (await this.name(args[0].name) === "u") { cancelled = true; controller.abort(reason); }
        return result;
      });
    }
    try {
      await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
      await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
      if (failure === "cancel") assert.equal(cancelled, true);
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
      assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    } finally { await fs.destroy(); }
  });
