import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { RetainedPdf } from "./retained-pdf-storage.js";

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

// Recorded LibreOffice WASM 24.8.8.0.0 (converter 2.7.2) reference:
// Level strokes include the space suffix; paragraph strike affects label and body.
for (const route of routes) for (const name of ["plain", "paragraph", "level", "reset"]) it(`preserves DOCX numbering strike ${name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-list-marker-strike/list-label-format-next-strike-${name}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0), {glyphs, paths} = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], [612, 792]);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 3);
  assert.equal(paths.length === 0, name === "plain");
  for (const [index, line] of lines.entries()) {
    assert.equal(line.map(g => g.unicode).join(""), `${index + 9}. Item ${index + 1}`);
    assert.ok(line.every(g => g.fontSize === 11 && g.fontName === "LiberationSans"));
    assert.ok(Math.abs(line[0]!.matrix[4] - 108.1) < 0.16);
    assert.ok(Math.abs(line.find(g => g.unicode === "I")!.matrix[4] - (index ? 126.35 : 120.25)) < 0.16);
    assert.ok(Math.abs(line[0]!.baselineY - (709.7 - 24.5 * index)) < 0.001);
    const strokes = paths.filter(path => {
      const first = path.segments[0]!;
      return first.kind === "move" && Math.abs(first.y - (712.6 - 24.5 * index)) < 0.001;
    });
    if (name === "plain") { assert.equal(strokes.length, 0); continue; }
    assert.ok(strokes.length > 0, `missing strike on line ${index + 1}`);
    let left = Infinity, right = -Infinity;
    for (const stroke of strokes) {
      const [start, end] = stroke.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      assert.ok(Math.abs(stroke.strokeWidth - 0.6) < 0.001);
      assert.deepEqual(stroke.strokeColor, {r: 0, g: 0, b: 0});
      left = Math.min(left, start.x); right = Math.max(right, end.x);
    }
    assert.ok(Math.abs(left - (name !== "reset" ? 108.1 : index ? 126.35 : 120.25)) < 0.16, `left ${left}`);
    assert.ok(Math.abs(right - (name === "level" ? index ? 126.4 : 120.3 : index ? 156.85 : 150.75)) < 0.16, `right ${right}`);
    for (const [glyphIndex, glyph] of line.entries()) {
      const center = glyph.matrix[4] + glyph.advanceWidth / 2;
      const covered = strokes.some(stroke => {
        const [start, end] = stroke.segments;
        return start?.kind === "move" && end?.kind === "line" && center > start.x && center < end.x;
      });
      assert.equal(covered, name === "paragraph" || (name === "level" ? glyphIndex < (index ? 4 : 3) : glyphIndex >= (index ? 4 : 3)), glyph.unicode);
    }
  }
});

// The same recorded WASM matrix also contains single-strike tab suffixes.
// Compare the complete painted union, including gaps between PDF operators.
const source = new Uint8Array(readFileSync(new URL("./fixtures/docx-list-marker-double-strike/source.docx", import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("./fixtures/docx-list-marker-double-strike/reference.json", import.meta.url), "utf8")) as {
  name: string; numbering: string; glyphs: [string, number, number, string, number][]; strokes: number[][];
}[];
for (const route of routes)
for (const expected of reference.filter(item => (route === "command" || item.name === "strike-tab") && (item.name.startsWith("strike-") || item.name.startsWith("none-"))))
it(`matches recorded single-strike suffix paint: ${expected.name} (${route})`, async () => {
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(source)), "word/numbering.xml": encode(expected.numbering)});
  const pdf = await convert(input, route), page = pdf.getPage(0), {glyphs, paths} = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], [612, 792]);
  const ink = glyphs.filter(g => g.unicode.trim());
  assert.equal(ink.length, expected.glyphs.length);
  for (const [index, glyph] of ink.entries()) {
    const [text, x, y, font, size] = expected.glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize], [text, font, size]);
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.15);
    assert.ok(Math.abs(glyph.baselineY - (792 - y)) < 0.001);
  }
  if (expected.name.startsWith("none-")) { assert.equal(paths.length, 0); return; }
  const baselines = [...new Set(ink.map(g => g.baselineY))];
  for (const baseline of baselines) {
    const strokes = paths.filter(path => path.segments[0]?.kind === "move" && Math.abs(path.segments[0].y - baseline - 2.9) < 0.001);
    assert.ok(strokes.length > 0);
    const recorded = expected.strokes.filter(stroke => Math.abs(792 - stroke[1]! - baseline - 2.9) < 0.001);
    let right = Math.min(...recorded.map(stroke => stroke[0]!));
    for (const stroke of strokes) {
      const [start, end] = stroke.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      assert.equal(stroke.strokeWidth, 0.6);
      assert.deepEqual(stroke.strokeColor, {r: 0, g: 0, b: 0});
      assert.ok(Math.abs(start.x - right) < 0.15, "strike has no blank gaps");
      right = end.x;
    }
    assert.ok(Math.abs(right - Math.max(...recorded.map(stroke => stroke[2]!))) < 0.15, `strike ends at ${right}`);
  }
  assert.ok(paths.every(path => {
    const start = path.segments[0];
    return start?.kind === "move" && baselines.some(y => Math.abs(start.y - y - 2.9) < 0.001);
  }), "no extra body decoration");
});

function document(suffix = "space", tab = 720) {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const level = (index: number, strike: string) => `<w:lvl w:ilvl="${index}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${index ? "%1.%2)" : "%1)"}"/>${suffix === "default" ? "" : `<w:suff w:val="${suffix}"/>`}<w:pPr><w:tabs><w:tab w:val="num" w:pos="${tab}"/></w:tabs><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="28"/>${strike}</w:rPr></w:lvl>`;
  const paragraph = (id: number, index = 0) => `<w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:numId w:val="${id}"/><w:ilvl w:val="${index}"/></w:numPr></w:pPr><w:r><w:rPr><w:strike w:val="0"/></w:rPr><w:t>Body words wrap onto another line and END</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${paragraph(1)}${paragraph(1, 1)}${paragraph(1, 1)}${paragraph(1)}${paragraph(1, 1)}${paragraph(2)}${paragraph(3)}<w:sectPr><w:pgSz w:w="5760" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${namespace}><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:strike w:val="1"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1">${level(0, '<w:strike w:val="1"/>')}${level(1, '<w:strike/>')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="9"/></w:lvlOverride></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/>${level(0, '<w:strike w:val="0"/>')}</w:lvlOverride></w:num><w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/>${level(0, '')}</w:lvlOverride></w:num></w:numbering>`)
  });
}

for (const [suffix, tab] of [["space", 720], ["nothing", 720], ["tab", 720], ["default", 1440], ["tab", 1000]] as const) it(`preserves level inheritance, resets, multilevel counters and wrapping with ${suffix}, tab ${tab}`, async () => {
  const pdf = await convert(document(suffix, tab), "command"), {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  const markers = lines.filter(line => line.some(g => g.unicode === ")"));
  assert.equal(markers.length, 7);
  const expected = ["9)", "9.1)", "9.2)", "10)", "10.1)", "1)", "1)"];
  for (const [index, line] of markers.entries()) {
    const label = line.slice(0, line.findIndex(g => g.unicode === ")") + 1);
    assert.equal(label.map(g => g.unicode).join(""), expected[index]);
    assert.ok(label.every(g => g.fontSize === 14 && g.fontName === "LiberationMono"));
    const strokes = paths.filter(path => {
      const start = path.segments[0]!;
      return start.kind === "move" && Math.abs(start.y - (label[0]!.baselineY + 3.2)) < 0.001;
    });
    assert.equal(strokes.length > 0, index !== 5, `marker ${expected[index]}`);
    // Strikes share the glyph paint origin, including the numbering suffix.
    const right = suffix === "tab" || suffix === "default" ? line.find(g => g.unicode === "B")!.matrix[4] : label[0]!.matrix[4] + (label.length + Number(suffix === "space")) * 8.4;
    for (const stroke of strokes) {
      const [start, end] = stroke.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(stroke.strokeWidth - 1) < 0.001);
      assert.ok(start.x >= label[0]!.matrix[4] - 1e-10);
      assert.ok(end.x <= right + 0.001);
    }
    if (index !== 5) {
      const endpoints = strokes.flatMap(path => path.segments.map(segment => "x" in segment ? segment.x : 0));
      assert.ok(Math.abs(Math.min(...endpoints) - label[0]!.matrix[4]) < 0.001);
      assert.ok(Math.abs(Math.max(...endpoints) - right) < 0.001, `strike endpoint ${Math.max(...endpoints)}, body ${right}`);
    }
  }
  assert.ok(lines.length > markers.length);
  for (const line of lines.filter(line => !markers.includes(line))) {
    assert.equal(line[0]!.matrix[4], 108.1);
    assert.ok(!paths.some(path => path.segments.some(segment => "y" in segment && Math.abs(segment.y - line[0]!.baselineY) < 3)), "no strike on wrapped body");
  }
});

for (const route of ["command", "sync"] as const)
it(`resolves direct and inherited strike independently for label, tab and body (${route})`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cases = [
    {style: "", level: "<w:strike/>", body: "", marker: true, gap: true, text: false},
    {style: "", level: "", body: "<w:strike/>", marker: false, gap: false, text: true},
    {style: "<w:strike/>", level: '<w:strike w:val="0"/>', body: "", marker: false, gap: false, text: true},
    {style: "<w:strike/>", level: "<w:strike/>", body: '<w:strike w:val="0"/>', marker: true, gap: true, text: false},
    {style: "<w:strike/>", level: "", body: "", marker: true, gap: true, text: true},
    {style: "", level: '<w:u w:val="words"/><w:strike/>', body: "", marker: true, gap: false, text: false},
    {style: "", level: '<w:u w:val="words"/>', body: "", marker: false, gap: false, text: false}
  ];
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${cases.map((item, i) => `<w:p><w:pPr><w:pStyle w:val="S${i}"/><w:numPr><w:numId w:val="${i + 1}"/></w:numPr></w:pPr><w:r><w:rPr>${item.body}</w:rPr><w:t>Body</w:t></w:r></w:p>`).join("")}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${cases.map((item, i) => `<w:style w:type="paragraph" w:styleId="S${i}"><w:rPr>${item.style}</w:rPr></w:style>`).join("")}</w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${ns}>${cases.map((item, i) => `<w:abstractNum w:abstractNumId="${i + 1}"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:tabs><w:tab w:val="num" w:pos="1800"/></w:tabs><w:ind w:left="1800" w:hanging="720"/></w:pPr><w:rPr>${item.level}</w:rPr></w:lvl></w:abstractNum><w:num w:numId="${i + 1}"><w:abstractNumId w:val="${i + 1}"/></w:num>`).join("")}</w:numbering>`)
  });
  const pdf = await convert(input, route), {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, cases.length);
  for (const [index, line] of lines.entries()) {
    assert.equal(line.map(g => g.unicode).join(""), "1.Body");
    const expected = cases[index]!, baseline = line[0]!.baselineY;
    const strike = paths.filter(path => path.segments[0]?.kind === "move" && path.segments[0].y > baseline && path.segments[0].y < baseline + 4);
    const covers = (x: number) => strike.some(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < x && end.x > x;
    });
    for (const [at, glyph] of line.entries()) assert.equal(covers(glyph.matrix[4] + glyph.advanceWidth / 2), at < 2 ? expected.marker : expected.text, `case ${index}, glyph ${glyph.unicode}`);
    const gap = (line[1]!.matrix[4] + line[1]!.advanceWidth + line[2]!.matrix[4]) / 2;
    assert.equal(covers(gap), expected.gap, `case ${index}, tab gap`);
    if (!expected.gap) assert.ok(!paths.some(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && Math.abs(start.y - baseline) < 4 && start.x < gap && end.x > gap;
    }), "word-only underline leaves the tab blank too");
  }
});

for (const route of ["command", "file"] as const)
for (const failure of ["input limit", "output limit", "storage failure", "cancel paint", "cancel publication"] as const)
it(`keeps numbered strikes bounded and atomic on ${failure} (${route})`, async t => {
  const input = document("tab"), saved = encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, strokes = 0, failedStorage = false;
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
        if (typeof value === "string" && value.includes("1 w\n") && value.includes(" l\nS\n") && ++strokes === 1) controller.abort(stopped);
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
    if (failure === "cancel paint") assert.equal(strokes, 1);
    assert.equal(closed, created);
    fs.read = read;
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});
