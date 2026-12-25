import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { OfficeXml } from "./retained-office-xml.js";
import { RetainedPdf } from "./retained-pdf-storage.js";
import kernedMarkers from "./fixtures/docx-command-kerned-numbering.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
function document(decoration: string, suffix: string, body = "<w:r><w:t>Body</w:t></w:r>", hanging = 360, family = "Courier New", size = 14, kerning = 0, label = "%1)", labelProperties = "") {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "[Content_Types].xml": encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'),
    "_rels/.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>'),
    "word/document.xml": encode(`<w:document ${namespace}><w:body><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${body}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${namespace}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:kern w:val="${kerning}"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="9"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${label}"/><w:suff w:val="${suffix}"/><w:pPr><w:ind w:left="720" w:hanging="${hanging}"/></w:pPr><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/>${labelProperties || `<w:u w:val="${decoration}"/>`}</w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`)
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
    assert.deepEqual(files.get("/doc.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "sync" ? ["doc.docx"] : ["doc.docx", "doc.pdf"]);
    const pdf = await PdfDocument.load(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    return {...page.evaluateDisplayList(), sha256: createHash("sha256").update(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf")).digest("hex")};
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
  for (const kerning of suffix !== "tab" ? [0, 2] : [0])
  for (const decoration of ["none", "single", "double", "words"]) it(`keeps generated numbering ${decoration} ${suffix} kern${kerning} paint within its recorded extent (${route})`, async () => {
    const {glyphs, paths} = await convert(document(decoration, suffix, undefined, 360, "Courier New", 14, kerning), route);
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

for (const hanging of [360, 720]) for (const failure of ["input limit", "output limit", "cancel", "paint cancel"] as const)
  it(`keeps generated-tab conversion atomic on ${failure} h${hanging}`, async t => {
    const input = document("double", "tab", undefined, hanging, "Courier New", 14, 2), previous = encode("saved PDF"), fs = createMemoryFuseFileSystem();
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
    if (failure === "paint cancel") {
      const append = RetainedPdf.prototype.append;
      t.mock.method(RetainedPdf.prototype, "append", async function (this: RetainedPdf, value: string | Uint8Array) {
        await append.call(this, value);
        if (typeof value === "string" && value.includes(" l\nS\n")) { cancelled = true; controller.abort(reason); }
      });
    }
    try {
      await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
      await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      }), error => failure.endsWith("cancel") ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
      if (failure.endsWith("cancel")) assert.equal(cancelled, true);
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
      assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    } finally { await fs.destroy(); }
  });

// Recorded actual WASM conversions across three fonts, two sizes, and the
// short/intermediate/wide tab boundaries. Only the level font/indent/u vary
// from the XML above. Coordinates are compacted from the reference PDFs.
const tabRecords: {font: string; size: number; hanging: number; decoration: string; baseline: number; x: number[]; strokes: number[][]}[] =
  JSON.parse(readFileSync(new URL("./fixtures/docx-numbering-tab-underlines.json", import.meta.url), "utf8"));
for (const route of ["sync", "command"] as const) for (const record of tabRecords)
  it(`matches recorded numbering gap ${record.font} ${record.size} h${record.hanging} ${record.decoration} (${route})`, async () => {
    const {glyphs, paths} = await convert(document(record.decoration, "tab", undefined, record.hanging, record.font, record.size), route);
    const visible = glyphs.filter(glyph => glyph.unicode.trim());
    assert.equal(visible.map(glyph => glyph.unicode).join(""), "9)Body");
    const markerFont = {"Arial": "LiberationSans", "Times New Roman": "LiberationSerif", "Courier New": "LiberationMono"}[record.font];
    for (const [index, glyph] of visible.entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - record.x[index]!) < 0.001, `glyph ${index} x`);
      assert.ok(Math.abs(glyph.baselineY - record.baseline) < 0.001, `glyph ${index} baseline`);
      assert.equal(glyph.fontSize, index < 2 ? record.size : 12);
      assert.equal(glyph.fontName, index < 2 ? markerFont : "LiberationSans");
    }
    const strokes = paths.map(path => {
      const [start, end] = path.segments;
      assert.equal(path.segments.length, 2);
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      return [start.x, end.x, start.y, path.strokeWidth];
    });
    // Buffered double/word underlines may split at glyph boundaries. Join only
    // touching pieces; preserve the overlapping marker and suffix origins.
    const joined = (lines: number[][]) => {
      const result: number[][] = [];
      for (const line of [...lines].sort((a, b) => a[2]! - b[2]! || a[0]! - b[0]!)) {
        const previous = result.at(-1);
        if (previous && Math.abs(previous[1]! - line[0]!) < 0.001 && Math.abs(previous[2]! - line[2]!) < 0.001 && previous[3] === line[3]) previous[1] = line[1]!;
        else result.push([...line]);
      }
      return result;
    };
    const actual = joined(strokes), expected = joined(record.strokes);
    assert.equal(actual.length, expected.length, `stroke count: ${JSON.stringify(actual)}`);
    for (const [i, line] of actual.entries()) for (const [j, value] of line.entries())
      assert.ok(Math.abs(value - expected[i]![j]!) < 0.001, `stroke ${i} coordinate ${j}: ${value} != ${expected[i]![j]}`);
  });

for (const route of ["sync", "command"] as const) for (const decoration of ["single", "double", "words"])
  it(`keeps authored ${decoration} body tabs unchanged after a wide numbering tab (${route})`, async () => {
    const body = `<w:r><w:rPr><w:u w:val="${decoration}"/></w:rPr><w:t>A</w:t><w:tab/><w:t>B</w:t></w:r>`;
    const page = await convert(document("double", "tab", body, 720), route);
    const control = await convert(document("none", "tab", body, 720), route);
    assert.deepEqual(page.glyphs, control.glyphs);
    const bodyPaths = page.paths.filter(path => {
      const start = path.segments[0];
      return start?.kind === "move" && start.x >= 108;
    });
    assert.ok(control.paths.length > 0);
    assert.deepEqual(bodyPaths, control.paths);
    const suffix = page.paths.filter(path => {
      const start = path.segments[0], end = path.segments[1];
      return start?.kind === "move" && end?.kind === "line" && Math.abs(start.x - 88.8) < 0.001 && Math.abs(end.x - 108) < 0.001;
    });
    assert.equal(suffix.length, 2, "both wide-gap strokes survive next to authored tabs");
  });

// Recorded from actual LibreOfficeDev 24.8.8.0.0 WASM / Matbee 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The fixture identifies each
// original input/reference and retains every glyph from the archived command.
// Narrow markers have no gap stroke; wide single/double markers keep their
// separate overlapping suffix strokes; word-only underlines omit the gap.
for (const record of kernedMarkers)
  it(`matches recorded command marker ${record.family} kern${record.kerning} h${record.hanging} ${record.decoration}`, async () => {
    const page = await convert(document(record.decoration, "tab", undefined, record.hanging, record.family, 14, record.kerning), "command");
    assert.equal(page.sha256, record.commandSha256, "complete command bytes unchanged");
    assert.equal(createHash("sha256").update(JSON.stringify(page.glyphs)).digest("hex"), record.glyphSha256, "complete glyph arrays unchanged");
    const strokes = page.paths.map(path => {
      const [start, end] = path.segments;
      assert.equal(path.segments.length, 2);
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      return [start.x, end.x, start.y, path.strokeWidth];
    });
    const round = (lines: number[][]) => lines.map(line => line.map(value => Math.round(value * 1e9) / 1e9));
    assert.deepEqual(round(strokes), round(record.strokes), "complete marker and suffix strokes with recorded font metrics");
  });

for (const family of ["Courier New", "Arial", "Times New Roman"])
for (const route of ["sync", "command"] as const) for (const hanging of [360, 720]) for (const decoration of ["single", "double", "words"])
  it(`keeps kerned ${family} authored ${decoration} tabs separate from the generated marker h${hanging} (${route})`, async () => {
    const body = `<w:r><w:rPr><w:u w:val="${decoration}"/></w:rPr><w:t>A</w:t><w:tab/><w:t>B</w:t></w:r>`;
    const page = await convert(document(decoration, "tab", body, hanging, family, 14, 2), route);
    const plain = await convert(document("none", "tab", body, hanging, family, 14, 2), route);
    assert.deepEqual(page.glyphs, plain.glyphs);
    const bodyPaths = page.paths.filter(path => {
      const start = path.segments[0];
      return start?.kind === "move" && start.x >= 108;
    });
    assert.ok(plain.paths.length > 0);
    assert.deepEqual(bodyPaths, plain.paths, "authored tabs retain their existing paint eligibility");
    if (route === "sync") assert.ok(bodyPaths.every(path => path.strokeMatrix?.[4] === 0), "authored tabs must not admit local shaped underline spans");
    const marker = page.paths[0]!.segments[0];
    assert.ok(marker?.kind === "move");
    assert.ok(Math.abs(marker.x - (hanging === 360 ? 90.1 : 72.1)) < 1e-9);
  });

// The same recorded WASM marker spans apply to the synchronous shaped painter.
// Check the marker separately, then the complete ordered marker and suffix paint.
for (const record of kernedMarkers)
  it(`completes recorded synchronous marker ${record.family} kern${record.kerning} h${record.hanging} ${record.decoration}`, async () => {
    const page = await convert(document(record.decoration, "tab", undefined, record.hanging, record.family, 14, record.kerning), "sync");
    assert.equal(createHash("sha256").update(JSON.stringify(page.glyphs)).digest("hex"), record.syncGlyphSha256, "all marker and body glyph records unchanged");
    if (!record.kerning) return; // Existing recorded kerning-off coverage above includes the suffix.
    const origin = record.hanging === 360 ? 90.1 : 72.1;
    const expected = record.strokes.filter(stroke => Math.abs(stroke[0]! - origin) < 0.001);
    if (!expected.length) { assert.equal(page.paths.length, 0); return; }
    const marker = page.paths.filter(path => {
      const start = path.segments[0];
      return start?.kind === "move" && start.x < expected[0]![1]! - 0.1;
    });
    assert.equal(marker.length, expected.length, "one complete stroke per marker underline, never one per glyph");
    for (const [index, path] of marker.entries()) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(path.segments.length, 2);
      assert.equal(start.y, end.y);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      const actual = [start.x, end.x, start.y, path.strokeWidth];
      for (const [coordinate, value] of actual.entries()) assert.ok(Math.abs(value - expected[index]![coordinate]!) < 1e-9, `${actual} != ${expected[index]}`);
      assert.equal(path.strokeMatrix?.[4], origin, "completed local paint origin");
    }
    if (record.decoration === "words") assert.equal(page.paths.length, marker.length, "word-only marker leaves the suffix unpainted");
    const strokes = page.paths.map(path => {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      return [start.x, end.x, start.y, path.strokeWidth];
    });
    const round = (lines: number[][]) => lines.map(line => line.map(value => Math.round(value * 1e9) / 1e9));
    assert.deepEqual(round(strokes), round(record.strokes), "recorded gap strokes paint after the overlapping marker strokes");
    for (const path of page.paths.slice(marker.length)) {
      const start = path.segments[0]!;
      assert.ok(start.kind === "move");
      assert.equal(path.strokeMatrix?.[4], start.x, "gap keeps its completed logical origin separate from the marker origin");
      assert.equal(path.strokeMatrix?.[5], page.glyphs[0]!.baselineY, "local tab baseline preserves stroke rasterization");
    }
  });

for (const family of ["Courier New", "Arial", "Times New Roman"])
for (const decoration of ["single", "double", "words"])
it(`preserves shaped ${family} marker pairs, word gaps, colors and equivalent styles (${decoration})`, async () => {
  const properties = '<w:color w:val="0000FF"/><w:u w:val="' + decoration + '" w:color="CC0000"/>';
  const body = '<w:r><w:t>Body</w:t></w:r>';
  const split = '<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:kern w:val="2"/></w:rPr><w:t>Bo</w:t></w:r><w:r><w:t>dy</w:t></w:r>';
  for (const suffix of ["tab", "space", "nothing"]) {
    const input = document(decoration, suffix, body, 720, family, 14, 2, "AV To", properties);
    const page = await convert(input, "sync");
    const equivalent = await convert(document(decoration, suffix, split, 720, family, 14, 2, "AV To", properties + '<w:kern w:val="2"/>'), "sync");
    assert.deepEqual(page, equivalent, "explicit inherited values and equivalent body runs do not split the marker");
    const plain = await convert(document("none", suffix, body, 720, family, 14, 2, "AV To", '<w:color w:val="0000FF"/>'), "sync");
    assert.deepEqual(page.glyphs, plain.glyphs, "decoration does not alter shaped advances or either font/color");
    const markerGlyphs = page.glyphs.filter(glyph => glyph.fontSize === 14);
    assert.equal(markerGlyphs.filter(glyph => glyph.unicode.trim()).map(glyph => glyph.unicode).join(""), "AVTo");
    assert.ok(markerGlyphs.every(glyph => glyph.color.b === 1 && glyph.color.r === 0));
    const markerCount = decoration === "single" ? 1 : 2;
    // Courier/Arial can advance this long label to the next tab stop; their
    // eligible suffix strokes are separate from the marker's word selection.
    const gapCount = suffix === "tab" && family !== "Times New Roman" && decoration !== "words" ? markerCount : 0;
    assert.equal(page.paths.length, markerCount + gapCount);
    assert.ok(page.paths.every(path => path.strokeColor?.r === 0.8 && path.strokeColor.g === 0 && path.strokeColor.b === 0));
    const tab = suffix === "tab" ? page : await convert(document(decoration, "tab", body, 720, family, 14, 2, "AV To", properties), "sync");
    if (suffix !== "space" || decoration === "words") assert.deepEqual(page.paths.slice(0, markerCount), tab.paths.slice(0, markerCount), "suffix leaves completed marker spans and word gaps intact");
    if (decoration === "words") {
      const [first, second] = page.paths;
      const end = first!.segments.at(-1)!, start = second!.segments[0]!;
      assert.ok(end.kind === "line" && start.kind === "move" && start.x > end.x, "real marker word gap remains unpainted");
    }
  }
});

it("keeps synchronous generated marker output atomic at the bidi shaping working limit", () => {
  // Ordinary Latin text streams past this bound; Hebrew needs the buffered bidi shaper.
  const input = document("double", "tab", `<w:r><w:t>${"א".repeat(65537)}</w:t></w:r>`, 720, "Courier New", 14, 2);
  const saved = encode("saved PDF"), files = new Map([["/doc.docx", input], ["/doc.pdf", saved]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/doc.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("paragraph working limit"), result.stderr);
  assert.deepEqual(files, new Map([["/doc.docx", input], ["/doc.pdf", saved]]));
});

for (const family of ["Courier New", "Arial", "Times New Roman"])
for (const decoration of ["single", "double", "words"])
it(`ends the ${family} generated ${decoration} selection before identically styled authored tabs`, async () => {
  const body = `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="28"/><w:u w:val="${decoration}"/></w:rPr><w:t>AB</w:t><w:tab/><w:t>CD</w:t></w:r>`;
  const page = await convert(document(decoration, "nothing", body, 720, family, 14, 2), "sync");
  const plain = await convert(document("none", "nothing", body, 720, family, 14, 2), "sync");
  assert.deepEqual(page.glyphs, plain.glyphs, "marker selection cannot change body glyph paint");
  const marker = page.paths.filter(path => path.strokeMatrix?.[4] === 72.1);
  assert.equal(marker.length, decoration === "double" ? 2 : 1);
  const authored = page.paths.filter(path => !marker.includes(path));
  assert.deepEqual(authored, plain.paths, "same decoration and font cannot extend the marker selection into authored text");
  assert.ok(authored.every(path => path.strokeMatrix?.[4] === 0), "authored tab selection retains its original global strokes");
});

for (const family of ["Courier New", "Arial", "Times New Roman"])
for (const hanging of [360, 720]) for (const kerning of [0, 2])
it(`keeps suffix paint in the label style across body resets: ${family} h${hanging} kern${kerning}`, async () => {
  const body = '<w:r><w:rPr><w:color w:val="00CC00"/><w:u w:val="none"/><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Body</w:t></w:r>';
  const label = '<w:color w:val="0000FF"/><w:u w:val="double" w:color="CC0000"/>';
  for (const suffix of ["tab", "space", "nothing"]) {
    const page = await convert(document("double", suffix, body, hanging, family, 14, kerning, "%1)", label), "sync");
    const plain = await convert(document("none", suffix, body, hanging, family, 14, kerning, "%1)", '<w:color w:val="0000FF"/>'), "sync");
    assert.deepEqual(page.glyphs, plain.glyphs, "suffix paint leaves every glyph and style boundary unchanged");
    assert.ok(page.glyphs.filter(glyph => glyph.fontSize === 14).every(glyph => glyph.color.b === 1 && glyph.color.r === 0));
    assert.ok(page.glyphs.filter(glyph => glyph.fontSize === 12).every(glyph => glyph.color.g === 0.8 && glyph.color.r === 0));
    assert.ok(page.paths.every(path => path.strokeColor?.r === 0.8 && path.strokeColor.g === 0 && path.strokeColor.b === 0));
    if (suffix === "tab") {
      const record = kernedMarkers.find(record => record.family === family && record.hanging === hanging && record.kerning === kerning && record.decoration === "double")!;
      const strokes = page.paths.map(path => {
        const [start, end] = path.segments;
        assert.ok(start?.kind === "move" && end?.kind === "line");
        return [start.x, end.x, start.y, path.strokeWidth];
      });
      const round = (lines: number[][]) => lines.map(line => line.map(value => Math.round(value * 1e9) / 1e9));
      assert.deepEqual(round(strokes), round(record.strokes), "body resets cannot change the label font's gap width or underline metrics");
    }
  }
});
