import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { RetainedPdf } from "./retained-pdf-storage.js";
import reference from "./fixtures/docx-numbering-wave/metrics.json" with {type: "json"};
import patternedReference from "./fixtures/docx-numbering-patterned-underline/metrics.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const routes = ["sync", "async", "file", "command"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args); };
    fs.write = async (...args) => { assert.ok(args[3].length <= 16384, "bounded backing writes"); return write(...args); };
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    const retained = route === "file" || route === "command";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
    return PdfDocument.load(retained ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. No reference runtime in tests.
// Sync and file cover both renderers; async and command retain wrapper controls.
for (const route of routes) for (const sample of reference)
if (route === "sync" || route === "file" || sample.name === "label-decoration-next-wave-tab")
it(`preserves recorded numbering decorations: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-numbering-wave/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
  const ink = glyphs.filter(g => g.unicode.trim());
  assert.equal(ink.length, sample.glyphs.length);
  for (const [index, glyph] of ink.entries()) {
    const expected = sample.glyphs[index]!;
    assert.equal(glyph.unicode, expected.text);
    assert.equal(glyph.fontName, expected.font);
    assert.equal(glyph.fontSize, expected.size);
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.15);
    assert.ok(Math.abs(glyph.baselineY - expected.y) < 0.001);
  }
  const waves = paths.filter(path => path.segments[1]?.kind === "cubic");
  assert.equal(waves.length, sample.waves.length);
  if (sample.name.includes("-none-")) assert.equal(paths.length, 0);
  if (sample.name.includes("-single-")) {
    // The recorded single underline reaches the body start, including the tab
    // suffix (161.95pt), before the body glyph paint origin at 162.1pt.
    for (const body of ink.filter(g => g.unicode === "I")) {
      const strokes = paths.filter(path => path.segments[0]?.kind === "move" && Math.abs(path.segments[0].y - body.baselineY + 1.2) < 0.001);
      assert.ok(strokes.length > 0);
      const ends = strokes.map(path => path.segments.at(-1)!);
      assert.ok(ends.every(end => end.kind === "line"));
      assert.ok(Math.abs(Math.max(...ends.map(end => "x" in end ? end.x : NaN)) - body.matrix[4]) < 0.15001, `single underline ends at ${Math.max(...ends.map(end => "x" in end ? end.x : NaN))}, body starts at ${body.matrix[4]}`);
      assert.ok(strokes.every(path => Math.abs(path.strokeWidth - 0.6) < 0.001));
    }
  }
  for (const [index, path] of waves.entries()) {
    const expected = sample.waves[index]!, start = path.segments[0]!;
    assert.ok(start.kind === "move");
    assert.ok(Math.abs(start.x - expected.x) < 0.15);
    assert.ok(Math.abs(start.y - expected.y) < 0.001);
    assert.equal(path.strokeWidth, 0.05);
    assert.equal(path.segments.length - 1, expected.curves);
    for (const [index, curve] of path.segments.slice(1).entries()) {
      assert.ok(curve.kind === "cubic");
      assert.ok(Math.abs(curve.x1 - start.x - index * expected.halfWave) < 0.001);
      assert.ok(Math.abs(curve.y1 - start.y) < 0.001);
      assert.ok(Math.abs(curve.x2 - start.x - (index + 0.5) * expected.halfWave) < 0.001);
      assert.ok(Math.abs(curve.y2 - start.y - (index % 2 ? -expected.height : expected.height)) < 0.001);
      assert.ok(Math.abs(curve.x - start.x - (index + 1) * expected.halfWave) < 0.001);
      assert.ok(Math.abs(curve.y - start.y) < 0.001);
    }
  }
});

for (const route of routes) for (const sample of patternedReference)
if (route === "sync" || route === "file" || sample.name === "label-dotted-next-dash-tab")
it(`preserves recorded patterned numbering: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-numbering-patterned-underline/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
  const ink = glyphs.filter(g => g.unicode.trim());
  assert.equal(ink.length, sample.glyphs.length);
  for (const [index, glyph] of ink.entries()) {
    const expected = sample.glyphs[index]!;
    assert.equal(glyph.unicode, expected.text);
    assert.equal(glyph.fontName, expected.font);
    assert.equal(glyph.fontSize, expected.size);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.15);
    assert.ok(Math.abs(glyph.baselineY - expected.y) < 0.001);
  }
  const single = sample.name.includes("-single-");
  if (!single) assert.equal(paths.length, sample.paths.length, "label and tab filler have separate patterns");
  for (const path of paths) {
    assert.equal(path.strokeWidth, 0.6);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0.4, b: 0.6});
    assert.deepEqual(path.dashArray ?? [], single ? [] : sample.name.includes("-dash-") ? [2.4, 1.2] : [0.6]);
    assert.equal(path.dashPhase ?? 0, 0, "each label and filler starts at phase zero");
    assert.equal(path.lineCap ?? 0, 0);
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(sample.paths.some(expected => Math.abs(792 - start.y - expected.rect[1]!) < 0.001 && start.x >= expected.rect[0]! - 0.15 && end.x <= expected.rect[2]! + 0.15), "no underline escapes the label or suffix");
  }
  for (const expected of sample.paths) {
    const portions = paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && Math.abs(792 - start.y - expected.rect[1]!) < 0.001 && start.x >= expected.rect[0]! - 0.15 && end.x <= expected.rect[2]! + 0.15;
    });
    assert.ok(portions.length);
    const points = portions.flatMap(path => path.segments.flatMap(segment => "x" in segment ? [segment.x] : []));
    assert.ok(Math.abs(Math.min(...points) - expected.rect[0]!) < 0.15);
    assert.ok(Math.abs(Math.max(...points) - expected.rect[2]!) < 0.15);
  }
});

function document(suffix = "space", underline = "wave", tab = 1440, bodyUnderline = '<w:u w:val="none"/>', family = "Courier New", size = 14, color = "") {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const level = (index: number, underline: string) => `<w:lvl w:ilvl="${index}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${index ? "A %1.%2)" : "A %1)"}"/>${suffix ? `<w:suff w:val="${suffix}"/>` : ""}<w:pPr><w:tabs><w:tab w:val="num" w:pos="${tab}"/></w:tabs><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/>${underline}</w:rPr></w:lvl>`;
  const paragraph = (id: number, index = 0) => `<w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:numId w:val="${id}"/><w:ilvl w:val="${index}"/></w:numPr></w:pPr><w:r><w:rPr>${bodyUnderline}</w:rPr><w:t>Body words wrap onto another line and END</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${paragraph(1)}${paragraph(1, 1)}${paragraph(1, 1)}${paragraph(1)}${paragraph(1, 1)}${paragraph(2)}${paragraph(3)}<w:sectPr><w:pgSz w:w="5760" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${namespace}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:u w:val="single"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1">${level(0, `<w:u w:val="${underline}"${color ? ` w:color="${color}"` : ""}/>`)}${level(1, `<w:u w:val="${underline}"${color ? ` w:color="${color}"` : ""}/>`)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="9"/></w:lvlOverride></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/>${level(0, '<w:u w:val="none"/>')}</w:lvlOverride></w:num><w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/>${level(0, '')}</w:lvlOverride></w:num></w:numbering>`)
  });
}


for (const route of ["command", "sync"] as const)
for (const suffix of ["space", "tab", "nothing"])
it(`keeps numbering levels, resets, counters and wrapped body separate (${suffix}, ${route})`, async () => {
  const layout = (pdf: PdfDocument) => pdf.getPage(0).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.matrix.map(n => Math.round(n * 1e6) / 1e6)]);
  const control = layout(await convert(document(suffix, "single"), route));
  for (const underline of ["wave", "dotted", "dash"]) {
    const pdf = await convert(document(suffix, underline), route);
    assert.equal(pdf.pageCount, 1);
    const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual(layout(pdf), control);
    const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
    const markers = lines.filter(line => line.some(g => g.unicode === ")"));
    assert.equal(markers.length, 7);
    const expected = ["A 9)", "A 9.1)", "A 9.2)", "A 10)", "A 10.1)", "A 1)", "A 1)"];
    const waves = paths.filter(path => underline === "wave" ? path.segments[1]?.kind === "cubic" : path.dashArray?.length);
    assert.equal(waves.length, suffix === "tab" ? 14 : 7);
    for (const [index, line] of markers.entries()) {
      const label = line.slice(0, line.findIndex(g => g.unicode === ")") + 1);
      assert.equal(label.map(g => g.unicode).join(""), expected[index]);
      assert.ok(label.every(g => g.fontSize === 14 && g.fontName === "LiberationMono"));
      // Selected Courier face: 4.2pt half-waves at 14pt, 2.2pt below baseline.
      const strokes = waves.filter(path => path.segments[0]?.kind === "move" && Math.abs(path.segments[0].y - label[0]!.baselineY + 2.2) < 0.001);
      assert.equal(strokes.length, suffix === "tab" ? 2 : 1);
      for (const path of strokes) {
        const start = path.segments[0]!, curve = path.segments[1]!;
        assert.ok(start.kind === "move");
        if (underline === "wave") {
          assert.ok(curve.kind === "cubic");
          assert.ok(Math.abs(curve.x - start.x - 4.2) < 0.001);
          assert.equal(path.strokeWidth, 0.05);
        } else {
          assert.ok(curve.kind === "line");
          assert.equal(path.strokeWidth, 1);
          assert.deepEqual(path.dashArray, underline === "dotted" ? [1] : [4, 2]);
          assert.equal(path.dashPhase ?? 0, 0);
          assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
        }
      }
    }
    assert.ok(lines.length > markers.length);
    for (const line of lines.filter(line => !markers.includes(line)))
      assert.ok(!paths.some(path => path.segments.some(segment => "y" in segment && Math.abs(segment.y - line[0]!.baselineY) < 3)), "wrapped body stays undecorated");
  }
});

for (const route of ["command", "sync"] as const)
for (const [underline, family, size, width, offset, color] of [
  ["dotted", "Arial", 12, 0.6, 1.3, "auto"],
  ["dash", "Arial", 24, 1.3, 2.6, "006699"],
  ["dotted", "Times New Roman", 12, 0.7, 1.4, "006699"],
  ["dash", "Courier New", 24, 1.7, 3.7, "auto"]] as const)
it(`uses label font metrics and ${color} paint for ${family} ${size}pt ${underline} (${route})`, async () => {
  const input = (kind: string) => document("tab", kind, 2400, '<w:u w:val="none"/>', family, size, color);
  const pdf = await convert(input(underline), route), control = await convert(input("single"), route);
  const display = pdf.getPage(0).evaluateDisplayList();
  const layout = (pdf: PdfDocument) => pdf.getPage(0).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.color, g.matrix]);
  assert.deepEqual(layout(pdf), layout(control));
  assert.equal(display.paths.length, 14, "all seven labels retain their abstract underline and separate tab filler");
  for (const path of display.paths) {
    const start = path.segments[0]!;
    assert.ok(start.kind === "move");
    assert.ok(display.glyphs.some(g => g.fontSize === size && Math.abs(g.baselineY - offset - start.y) < 0.001));
    assert.equal(path.strokeWidth, width);
    assert.deepEqual(path.dashArray, underline === "dotted" ? [width] : [4 * width, 2 * width]);
    assert.equal(path.dashPhase ?? 0, 0);
    assert.deepEqual(path.strokeColor, color === "auto" ? {r: 1, g: 1, b: 1} : {r: 0, g: 0.4, b: 0.6});
  }
});

for (const suffix of ["tab", "", "space", "nothing"])
for (const tab of [1440, 1800])
it(`paints single numbering suffixes without changing counters or wrapped text (${suffix || "default"}, ${tab})`, async () => {
  const pdf = await convert(document(suffix, "single", tab), "command");
  const control = await convert(document(suffix, "none", tab), "command");
  const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
  const layout = (pdf: PdfDocument) => pdf.getPage(0).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.matrix.map(n => Math.round(n * 1e6) / 1e6)]);
  assert.deepEqual(layout(pdf), layout(control));
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  const markers = lines.filter(line => line.some(g => g.unicode === ")"));
  assert.equal(markers.length, 7);
  const expected = ["A 9)", "A 9.1)", "A 9.2)", "A 10)", "A 10.1)", "A 1)", "A 1)"];
  for (const [index, line] of markers.entries()) {
    const label = line.slice(0, line.findIndex(g => g.unicode === ")") + 1);
    assert.equal(label.map(g => g.unicode).join(""), expected[index]);
    const strokes = paths.filter(path => path.segments[0]?.kind === "move" && Math.abs(path.segments[0].y - label[0]!.baselineY + 2.2) < 0.001);
    assert.ok(strokes.length > 0, "the abstract single underline survives instance resets and omitted underline");
    const body = line.find(g => g.unicode === "B")!;
    const segments = strokes.map(path => {
      const start = path.segments[0]!, end = path.segments.at(-1)!;
      assert.ok(start.kind === "move" && end.kind === "line");
      return [start.x, end.x] as const;
    }).sort((a, b) => a[0] - b[0]);
    assert.ok(Math.abs(segments[0]![0] - label[0]!.matrix[4]) < 0.001);
    // Short tab gaps fit no complete blank; a single blank keeps its natural width.
    const end = suffix === "tab" || !suffix
      ? tab === 1440 ? [144, 140.5, 140.5, 140.4, 178.3, 144, 144][index]! : [162, 162, 162, 162, 157.2, 162, 162][index]!
      : body.matrix[4];
    assert.ok(Math.abs(segments.at(-1)![1] - end) < 0.001, "underline stops at the painted suffix endpoint");
    for (let i = 1; i < segments.length; i++) assert.ok(segments[i]![0] - segments[i - 1]![1] < 0.001 && segments[i - 1]![1] - segments[i]![0] < 0.10001, "marker and tab strokes meet with at most two twips of overlap");
  }
  assert.ok(lines.length > markers.length, "body wraps");
  for (const line of lines.filter(line => !markers.includes(line)))
    assert.ok(!paths.some(path => path.segments.some(segment => "y" in segment && Math.abs(segment.y - line[0]!.baselineY) < 3)), "wrapped body stays undecorated");
});

for (const underline of ["single", "words", "none"])
it(`keeps inherited body decoration separate from ${underline} numbering tabs`, async () => {
  const pdf = await convert(document("tab", underline, 1800, ""), "sync");
  const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
  const first = glyphs[0]!, body = glyphs.find(g => g.unicode === "B")!;
  const strokes = paths.filter(path => path.segments[0]?.kind === "move" && Math.abs(path.segments[0].y - first.baselineY + 2.2) < 0.001);
  const suffix = strokes.filter(path => {
    const start = path.segments[0]!, end = path.segments.at(-1)!;
    return start.kind === "move" && end.kind === "line" && start.x < body.matrix[4] - 0.1 && Math.abs(end.x - (body.matrix[4] - 0.1)) < 0.001;
  });
  assert.equal(suffix.length, underline === "single" ? 1 : 0, "words mode leaves tab blank");
  assert.ok(paths.some(path => path.segments[0]?.kind === "move" && path.segments[0].x >= body.matrix[4] - 0.1 - 1e-10), "body keeps inherited underline");
});

for (const route of ["command", "file"] as const)
for (const underline of ["wave", "single", "dotted", "dash"])
for (const failure of ["input limit", "output limit", "storage failure", "cancel paint", "cancel publication"] as const)
it(`keeps numbered ${underline} bounded and atomic on ${failure} (${route})`, async t => {
  const input = document("tab", underline), saved = encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, curves = 0, failedStorage = false;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
    fs.write = async (...args) => {
      assert.ok(args[3].length <= 16384);
      return write(...args);
    };
    if (failure === "storage failure") {
      const write = PagedStorage.prototype.write;
      let writes = 0;
      t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
        assert.ok(bytes.length <= 16384);
        if (++writes === 8) { failedStorage = true; throw stopped; }
        return write.call(this, position, bytes);
      });
    }
    if (failure === "cancel paint") {
      const append = RetainedPdf.prototype.append;
      t.mock.method(RetainedPdf.prototype, "append", async function(this: RetainedPdf, value: string | Uint8Array) {
        if (typeof value === "string" && (underline === "wave" ? value.endsWith(" c\n") : underline === "single" ? value.includes(" l\nS\n") : value.includes("] 0 d")) && ++curves === 1) controller.abort(stopped);
        await append.call(this, value);
      });
    }
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    const args = ["--convert-to", "pdf", "/doc.docx"], io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "storage failure") {
      assert.notEqual((await operation()).exitCode, 0);
      assert.equal(failedStorage, true);
    } else await assert.rejects(operation, error => failure.endsWith("limit") ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === stopped);
    if (failure === "cancel paint") assert.equal(curves, 1);
    assert.equal(closed, created);
    fs.read = read;
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});

for (const route of ["command", "sync"] as const)
for (const suffix of ["tab", "nothing"])
it(`uses device widths for double-wave numbered labels (${suffix}, ${route})`, async () => {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const input = (underline: string) => createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${namespace}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`),
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${[0, 1].map(() => '<w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Body</w:t></w:r></w:p>').join("")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="10"/><w:numFmt w:val="decimal"/><w:lvlText w:val="A %1."/><w:suff w:val="${suffix}"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="1440"/></w:tabs><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/><w:u w:val="${underline}"/></w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`)
  });
  const actual = (await convert(input("wavyDouble"), route)).getPage(0).evaluateDisplayList();
  const single = (await convert(input("single"), route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(actual.glyphs, single.glyphs, "numbering and suffix layout stay unchanged");
  const labels = actual.glyphs.filter(g => g.unicode === "A");
  assert.equal(labels.length, 2);
  for (const label of labels) {
    const strokes = actual.paths.filter(path => {
      const start = path.segments[0]!;
      return start.kind === "move" && path.segments[1]?.kind === "cubic"
        && Math.abs(start.x - (label.matrix[4] - (suffix === "tab" ? 0.1 : 0))) < 0.001
        && Math.abs(start.y - label.baselineY) < 2;
    });
    assert.equal(strokes.length, 2, "both waves start at the label, separately from the suffix");
    for (const path of strokes) {
      assert.equal(path.segments.length - 1, 16);
      const end = path.segments.at(-1)!;
      assert.ok(end.kind === "cubic");
      assert.ok(Math.abs(end.x - (label.matrix[4] - (suffix === "tab" ? 0.1 : 0)) - 25.6) < 0.001);
    }
  }
});
