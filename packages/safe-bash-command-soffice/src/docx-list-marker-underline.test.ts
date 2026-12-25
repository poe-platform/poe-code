import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { OfficeXml } from "./retained-office-xml.js";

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
// level strokes include the space suffix; paragraph underline affects only body text.
for (const route of routes) for (const name of ["plain", "paragraph", "level", "reset"]) it(`preserves DOCX numbering underline ${name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-list-marker-underline/list-label-format-next-underline-${name}.docx`, import.meta.url)));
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
      return first.kind === "move" && Math.abs(first.y - (708.5 - 24.5 * index)) < 0.001;
    });
    if (name === "plain") { assert.equal(strokes.length, 0); continue; }
    assert.ok(strokes.length > 0, `missing underline on line ${index + 1}`);
    let left = Infinity, right = -Infinity;
    for (const stroke of strokes) {
      const [start, end] = stroke.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      assert.ok(Math.abs(stroke.strokeWidth - 0.6) < 0.001);
      assert.deepEqual(stroke.strokeColor, {r: 0, g: 0, b: 0});
      left = Math.min(left, start.x); right = Math.max(right, end.x);
    }
    assert.ok(Math.abs(left - (name === "level" ? 108.1 : index ? 126.35 : 120.25)) < 0.16, `left ${left}`);
    assert.ok(Math.abs(right - (name === "level" ? index ? 126.4 : 120.3 : index ? 156.85 : 150.75)) < 0.16, `right ${right}`);
    for (const [glyphIndex, glyph] of line.entries()) {
      const center = glyph.matrix[4] + glyph.advanceWidth / 2;
      const covered = strokes.some(stroke => {
        const [start, end] = stroke.segments;
        return start?.kind === "move" && end?.kind === "line" && center > start.x && center < end.x;
      });
      assert.equal(covered, name === "level" ? glyphIndex < (index ? 4 : 3) : glyphIndex >= (index ? 4 : 3), glyph.unicode);
    }
  }
});

function document(suffix = "space", decoration = "single", color?: string) {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const level = (index: number, underline: string) => `<w:lvl w:ilvl="${index}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${index ? "%1.%2)" : "%1)"}"/><w:suff w:val="${suffix}"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="28"/>${color === undefined ? "" : '<w:color w:val="FF0000"/>'}${underline}</w:rPr></w:lvl>`;
  const paragraph = (id: number, index = 0) => `<w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:numId w:val="${id}"/><w:ilvl w:val="${index}"/></w:numPr></w:pPr><w:r><w:rPr><w:u w:val="none"/></w:rPr><w:t>Body words wrap onto another line and END</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${paragraph(1)}${paragraph(1, 1)}${paragraph(1, 1)}${paragraph(1)}${paragraph(1, 1)}${paragraph(2)}${paragraph(3)}<w:sectPr><w:pgSz w:w="5760" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${namespace}><w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:u w:val="single"${color === undefined ? "" : ' w:color="00FF00"'}/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1">${level(0, `<w:u w:val="${decoration}"${color ? ` w:color="${color}"` : ""}/>`)}${level(1, decoration === "single" && color === undefined ? '<w:u w:val="single"/>' : `<w:u w:val="${decoration}"${color ? ` w:color="${color}"` : ""}/>`)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="9"/></w:lvlOverride></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/>${level(0, '<w:u w:val="none"/>')}</w:lvlOverride></w:num><w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/>${level(0, '')}</w:lvlOverride></w:num></w:numbering>`)
  });
}

// Recorded Matbee converter 2.7.2 / LibreOffice WASM 24.8.8.0.0,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Counter fixtures retain every
// original ZIP entry, recompressed only: named styles, ilvl before numId, and one
// numbering relationship/content type. These measurements cover text and layout;
// decoration remains independently asserted below. No live oracle runs in tests.
for (const route of ["sync", "command"] as const) for (const source of ["generated", "omitted", "explicit-one"] as const) it(`preserves recorded DOCX counter starts and overrides with ${source} start (${route})`, async () => {
  const input = source === "generated" ? document() : new Uint8Array(readFileSync(new URL(`./fixtures/docx-list-marker-underline/counter-start-${source}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0), {glyphs} = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], [288, 792]);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  // Explicit top-level overrides stay 9 and 1; only omitted level starts are zero.
  const labels = source === "omitted" ? ["9)", "9.0)", "9.1)", "10)", "10.0)", "1)", "1)"] : ["9)", "9.1)", "9.2)", "10)", "10.1)", "1)", "1)"];
  assert.deepEqual(lines.map(line => line.map(g => g.unicode).join("")), [
    `${labels[0]} Body words wrap onto`, "another line and END",
    `${labels[1]} Body words wrap `, "onto another line and ", "END",
    `${labels[2]} Body words wrap `, "onto another line and ", "END",
    `${labels[3]} Body words wrap `, "onto another line and ", "END",
    `${labels[4]} Body words `, "wrap onto another line ", "and END",
    `${labels[5]} Body words wrap onto`, "another line and END",
    `${labels[6]} Body words wrap onto`, "another line and END"
  ]);
  const topBaselines = [83.65, 98.55, 112.95, 127.85, 141.3, 155.7, 170.6, 184.05, 198.45, 213.35, 226.8, 241.2, 256.1, 269.55, 283.95, 298.85, 313.25, 328.15];
  for (const [index, line] of lines.entries()) assert.ok(Math.abs(line[0]!.baselineY - (792 - topBaselines[index]!)) < 0.001);
});

for (const decoration of ["single", "double", "words"]) for (const route of ["sync", "command"] as const) for (const suffix of ["space", "nothing", "tab"]) it(`preserves abstract level underlines, multilevel counters and wrapping with ${decoration} ${suffix} (${route})`, async () => {
  const pdf = await convert(document(suffix, decoration), route), {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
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
      return start.kind === "move" && (decoration === "double" ? [1.6, 3.4] : [2.2]).some(offset => Math.abs(start.y - (label[0]!.baselineY - offset)) < 0.001);
    });
    assert.ok(strokes.length > 0, "abstract-level underline survives instance overrides");
    const origin = label[0]!.matrix[4];
    // Tab suffixes paint whole blanks: short gaps stay empty and a single
    // blank retains its width; longer gaps stretch to the tab stop.
    const expectedEnd = suffix === "tab" && decoration !== "words" ? [106.9, 142.9, 142.9, 142.9, 140.4, 106.9, 106.9][index]! : origin + (label.length + Number(suffix === "space" && decoration !== "words")) * 8.4;
    for (const stroke of strokes) {
      const [start, end] = stroke.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(stroke.strokeWidth - (decoration === "double" ? 0.6 : 1)) < 0.001);
      assert.ok(start.x >= origin - 1e-10);
      assert.ok(end.x <= expectedEnd + 0.001, JSON.stringify({index, start, end, origin, expectedEnd}));
    }
    assert.deepEqual([...new Set(strokes.map(path => Math.round((label[0]!.baselineY - (path.segments[0] as {y: number}).y) * 10) / 10))], decoration === "double" ? [1.6, 3.4] : [2.2]);
    const endpoints = strokes.flatMap(path => path.segments.map(segment => "x" in segment ? segment.x : 0));
    assert.ok(Math.abs(Math.min(...endpoints) - origin) < 0.001, JSON.stringify({index, endpoints, origin, expectedEnd}));
    assert.ok(Math.abs(Math.max(...endpoints) - expectedEnd) < 0.001, JSON.stringify({index, endpoints, origin, expectedEnd}));
  }
  assert.ok(lines.length > markers.length);
  for (const line of lines.filter(line => !markers.includes(line))) {
    assert.equal(line[0]!.matrix[4], 108.1);
    assert.ok(!paths.some(path => path.segments.some(segment => "y" in segment && Math.abs(segment.y - line[0]!.baselineY) < 3)), "no underline on wrapped body");
  }
});

for (const decoration of ["double", "words"]) for (const failure of ["input limit", "output limit", "cancel"] as const) it(`preserves ${decoration} underlined-list source and existing PDF on ${failure}`, async t => {
  const input = document("space", decoration, "0000FF"), previous = encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel numbering underline");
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

// Compact measurements from the supplied LibreOffice WASM 24.8.8.0.0 PDFs
// (@matbee/libreoffice-converter 2.7.2); no reference process runs in tests.
for (const decoration of ["double", "words"]) for (const route of ["sync", "command"] as const) for (const suffix of ["space", "tab", "nothing"]) it(`matches recorded ${decoration} numbering paint and unchanged controls with ${suffix} (${route})`, async () => {
  const directory = decoration === "words" ? "docx-list-word-underline" : "docx-list-double-underline";
  const reference = JSON.parse(readFileSync(new URL(`./fixtures/${directory}/wasm.json`, import.meta.url), "utf8")) as Record<string, {glyphs: [string, number, number, number][]; strokes: number[][]}>;
  const load = (style: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${directory}/${style}-${suffix}.docx`, import.meta.url)));
  const pdf = await convert(load(decoration), route), page = pdf.getPage(0).evaluateDisplayList();
  for (const style of ["none", "single"]) {
    const control = (await convert(load(style), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs, control.glyphs, "decoration preserves every glyph and its layout");
    assert.equal(control.paths.length === 0, style === "none");
  }
  const recorded = reference[suffix]!;
  const glyphs = page.glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.length, recorded.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const [text, x, y, size] = recorded.glyphs[index]!;
    assert.equal(glyph.unicode, text); assert.equal(glyph.fontSize, size);
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.15);
    assert.ok(Math.abs(glyph.baselineY - y) < 0.001);
  }
  const strokes = page.paths.map(path => {
    const [a, b] = path.segments;
    assert.ok(a?.kind === "move" && b?.kind === "line");
    assert.equal(a.y, b.y);
    return [path.strokeWidth, a.x, a.y, b.x, b.y];
  });
  // Adjacent glyph portions may split a stroke; compare their combined coverage.
  for (const [width, x, y, end] of recorded.strokes) {
    const matching = strokes.filter(s => Math.abs(s[2]! - y!) < 0.001 && s[1]! >= x! - 0.15 && s[3]! <= end! + 0.15).sort((a,b) => a[1]! - b[1]!);
    assert.ok(matching.length > 0);
    let right = x!;
    for (const stroke of matching) { assert.equal(stroke[0], width); assert.ok(Math.abs(stroke[1]! - right) < 0.15); right = stroke[3]!; }
    assert.ok(Math.abs(right - end!) < 0.15);
  }
  for (const stroke of strokes) assert.ok(recorded.strokes.some(([width, x, y, end]) => width === stroke[0] && Math.abs(y! - stroke[2]!) < 0.001 && stroke[1]! >= x! - 0.15 && stroke[3]! <= end! + 0.15), "no paint outside label and suffix");
});

for (const route of ["sync", "command"] as const) for (const decoration of ["single", "double", "wave", "words"]) for (const suffix of ["space", "tab", "nothing"]) it(`keeps numbering ${decoration} underline paint independent with ${suffix} (${route})`, async () => {
  const control = (await convert(document(suffix, decoration, ""), route)).getPage(0).evaluateDisplayList();
  assert.ok(control.paths.length > 0, "omitted color retains the label underline");
  for (const path of control.paths) assert.deepEqual(path.strokeColor ?? path.fillColor, {r: 1, g: 0, b: 0}, "omitted color follows red labels, not green paragraph underline");
  for (const color of ["0000FF", "000000"]) {
    const page = (await convert(document(suffix, decoration, color), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs, control.glyphs, "color preserves glyphs, counters, wrapping and baselines");
    assert.deepEqual(page.paths.map(path => [path.segments, path.strokeWidth]), control.paths.map(path => [path.segments, path.strokeWidth]), "color preserves decoration extents and level resets");
    for (const path of page.paths) assert.deepEqual(path.strokeColor ?? path.fillColor, {r: 0, g: 0, b: color === "0000FF" ? 1 : 0});
  }
});
