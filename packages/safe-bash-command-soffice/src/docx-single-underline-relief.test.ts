import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { CosByteLexer, parseContentOperators, PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const routes = ["sync", "async", "file", "command"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
    fs.write = async (...args) => { assert.ok(args[3].length <= 16384); return write(...args); };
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
    const pdf = PdfDocument.load(retained ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
    for (const page of pdf.getPages()) {
      const bytes = page.getRawContentStream(), lexer = new CosByteLexer(bytes), operators: string[] = [];
      for (let token = lexer.nextToken(); token; token = lexer.nextToken()) if (token.kind === "keyword") operators.push(token.value);
      assert.deepEqual(operators, [...parseContentOperators(bytes)].map(command => command.operator), "valid operator boundaries");
      assert.equal(operators.filter(op => op === "q").length, operators.filter(op => op === "Q").length, "balanced graphics state");
      assert.equal(operators.filter(op => op === "BDC" || op === "BMC").length, operators.filter(op => op === "EMC").length, "balanced marked content");
    }
    return pdf;
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: Single underlines shift (+0.3,+0.3)pt for emboss and (-0.3,-0.3)pt for imprint at both 12pt and 18pt.
// Relief uses the glyph relief color; foreground keeps its independent RGB.
// Compare label lengths with the plain control to preserve authored 100% width.
const reference = {
  body: [[128.8, 84.55, 163.4]], footnote: [[135.45, 718.75, 170.05]], endnote: [[131.45, 138, 166.05]],
  "label-space": [[108.1, 90.9, 145.1], [108.1, 124.7, 155.1], [108.1, 158.5, 155.1]],
  "label-tab": [[108.1, 90.9, 162], [108.1, 124.7, 161.95], [108.1, 158.5, 161.95]],
  "label-nothing": [[108.1, 90.9, 140.1], [108.1, 124.7, 150.1], [108.1, 158.5, 150.1]]
};
const contexts = ["body", "footnote", "endnote", "label-space", "label-tab", "label-nothing"] as const;
const orange = {r: 0.8, g: 0.2, b: 0}, gray = {r: 192 / 255, g: 192 / 255, b: 192 / 255};
const rounded = (value: unknown) => JSON.parse(JSON.stringify(value, (_, item) => typeof item === "number" ? +item.toFixed(5) : item));
const geometry = (g: PdfPlacedGlyph) => [g.unicode, g.matrix.map(value => +value.toFixed(6)), g.fontSize, g.fontName, +g.advanceWidth.toFixed(6), g.color];
for (const route of routes) for (const context of contexts)
it(`applies emboss and imprint to single underlines in ${context} (${route})`, async () => {
  const omittedPdf = await convert(new Uint8Array(readFileSync(new URL(`./fixtures/docx-single-underline-emboss/${context}-none-omitted.docx`, import.meta.url))), route);
  assert.equal(omittedPdf.pageCount, 1);
  const omitted = omittedPdf.getPage(0).evaluateDisplayList();
  for (const effect of ["emboss", "imprint"] as const) {
    const results = [];
    for (const variant of [`${effect}-1`, `${effect}-0`]) {
      const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-single-underline-${effect}/${context}-${variant}.docx`, import.meta.url)));
      const pdf = await convert(input, route);
      assert.equal(pdf.pageCount, 1);
      results.push(pdf.getPage(0).evaluateDisplayList());
    }
    const [enabled, disabled] = results;
    assert.deepEqual(disabled, omitted, "explicit false equals omitted");
    assert.deepEqual(enabled!.glyphs.filter(g => g.actualText !== "").map(geometry), disabled!.glyphs.map(geometry), "effect preserves glyphs and layout");
    const foreground = enabled!.paths.filter(path => path.strokeColor?.r === orange.r);
    assert.ok(foreground.length);
    for (const [left, top, right] of reference[context]) {
      const portions = foreground.filter(path => path.segments.some(point => "y" in point && Math.abs(792 - point.y - top!) < 0.001));
      assert.ok(portions.length, "recorded underline baseline");
      const points = portions.flatMap(path => path.segments.flatMap(point => "x" in point ? [point.x] : []));
      assert.ok(Math.abs(Math.min(...points) - left!) < 0.15, "recorded left edge within PDF device rounding");
      assert.ok(Math.abs(Math.max(...points) - right!) < 0.15, "recorded right edge including the suffix");
    }
    // Native ordinary and relief painters round device endpoints independently.
    const plain = disabled!.paths.filter(path => path.strokeColor?.r === orange.r);
    assert.equal(foreground.length, plain.length);
    for (const [index, path] of foreground.entries()) {
      const control = plain[index]!;
      assert.deepEqual({...path, segments: undefined, strokeMatrix: undefined}, {...control, segments: undefined, strokeMatrix: undefined});
      assert.equal(path.segments.length, control.segments.length);
      for (const [i, point] of path.segments.entries()) {
        const expected = control.segments[i]!;
        assert.equal(point.kind, expected.kind);
        assert.ok("x" in point && "x" in expected && "y" in point && "y" in expected);
        assert.ok(Math.abs(point.x - expected.x) < 0.15, "ordinary and relief endpoint device rounding");
        assert.ok(Math.abs(point.y - expected.y) < 0.00001, "ordinary and relief baseline");
      }
    }
    const reliefs = enabled!.paths.filter(path => Math.abs((path.strokeColor?.r ?? -1) - gray.r) < 0.000001 && path.strokeWidth === (context.startsWith("label") ? 1 : 0.6));
    assert.equal(reliefs.length, foreground.length, "every underline portion has a relief, including suffixes");
    const offset = effect === "imprint" ? -0.3 : 0.3;
    for (const [index, relief] of reliefs.entries()) {
      const line = foreground[index]!;
      assert.deepEqual(rounded(relief.strokeColor), rounded(gray));
      assert.equal(relief.fillColor, undefined);
      assert.equal(relief.strokeWidth, line.strokeWidth);
      assert.equal(relief.segments.length, line.segments.length);
      for (const [i, segment] of relief.segments.entries()) {
        const plain = line.segments[i]!;
        assert.ok(segment.kind === "move" || segment.kind === "line");
        assert.ok(plain.kind === "move" || plain.kind === "line");
        assert.ok(Math.abs(segment.x - plain.x - offset) < 0.00001);
        assert.ok(Math.abs(segment.y - plain.y + offset) < 0.00001);
      }
      assert.ok(enabled!.operations!.findIndex(op => op.value === relief) < enabled!.operations!.findIndex(op => op.value === line), "relief paints before foreground");
    }
    assert.ok(enabled!.glyphs.some(g => g.actualText === "") || enabled!.paths.some(path => path.fillColor), "glyph reliefs remain present");
    assert.deepEqual(enabled!.paths.filter(path => path.strokeColor && !foreground.includes(path) && !reliefs.includes(path)), disabled!.paths.filter(path => path.strokeColor?.r !== orange.r), "ordinary note separators stay unchanged");
  }
});

for (const effect of ["emboss", "imprint"] as const)
for (const route of ["command", "file"] as const)
for (const failure of ["input limit", "output limit", "storage failure", "cancel conversion", "cancel publication"] as const)
it(`keeps ${effect} underlines bounded and output atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-single-underline-${effect}/label-space-${effect}-1.docx`, import.meta.url)));
  const saved = new TextEncoder().encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), stopped = new Error(failure), scratch = new Set<unknown>();
  let created = 0, closed = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    if (failure === "storage failure" || failure === "cancel conversion") {
      const write = PagedStorage.prototype.write; let writes = 0;
      t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
        assert.ok(bytes.length <= 16384);
        if (++writes === 8) {
          if (failure === "storage failure") throw stopped;
          controller.abort(stopped);
        }
        return write.call(this, position, bytes);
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
    if (failure === "storage failure") assert.equal((await operation()).exitCode, 1);
    else await assert.rejects(operation, error => failure.endsWith("limit") ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === stopped);
    assert.equal(closed, created);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
// Exercise both painters with one document: inherited relief, direct resets,
// three faces/sizes, black/white/color text and independent/automatic line RGB.
for (const effect of ["emboss", "imprint"] as const)
for (const route of ["sync", "file"] as const)
it(`resolves inherited single-underline ${effect} across colors, faces and wraps (${route})`, async () => {
  const samples = [
    {family: "Courier New", size: 8, color: "000000", line: "CC3300", relief: 0, foreground: orange},
    {family: "Times New Roman", size: 12, color: "FfFfFf", line: "000000", relief: 0, foreground: {r: 1, g: 1, b: 1}},
    {family: "Arial", size: 18, color: "006699", line: "auto", relief: 192 / 255, foreground: {r: 1, g: 1, b: 1}}
  ];
  const source = (enabled: boolean, reset: boolean) => createStoredZipArchive({
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${ns}"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Raised"><w:name w:val="Raised"/><w:rPr><w:${effect} w:val="${enabled ? 1 : 0}"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Raised"/></w:style></w:styles>`),
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body>${samples.map(sample => `<w:p>${run("Before ")}${run("HHHH HHHH HHHH HHHH HHHH HHHH", `<w:rStyle w:val="Child"/><w:rFonts w:ascii="${sample.family}" w:hAnsi="${sample.family}"/><w:sz w:val="${sample.size * 2}"/><w:b/><w:i/><w:color w:val="${sample.color}"/><w:u w:val="single" w:color="${sample.line}"/>${reset ? `<w:${effect} w:val="0"/>` : ""}`)}${run(" After")}</w:p>`).join("")}<w:sectPr><w:pgSz w:w="5000" w:h="15840"/><w:pgMar w:left="1000" w:right="1000" w:top="720" w:bottom="720"/></w:sectPr></w:body></w:document>`)
  });
  const [enabled, disabled, reset] = await Promise.all([convert(source(true, false), route), convert(source(false, false), route), convert(source(true, true), route)]);
  const display = enabled.getPage(0).evaluateDisplayList(), plain = disabled.getPage(0).evaluateDisplayList();
  assert.deepEqual(reset.getPage(0).evaluateDisplayList(), plain, "direct false clears inherited relief");
  assert.deepEqual(display.glyphs.filter(g => g.actualText !== "").map(g => geometry(g).slice(0, -1)), plain.glyphs.map(g => geometry(g).slice(0, -1)), "relief cannot move or duplicate text");
  assert.ok(new Set(display.glyphs.filter(g => g.unicode === "H").map(g => g.baselineY)).size > samples.length, "text wraps");
  const strokes = display.paths.filter(path => path.strokeColor), plainStrokes = plain.paths.filter(path => path.strokeColor);
  assert.equal(strokes.length, plainStrokes.length * 2);
  for (const [i, line] of plainStrokes.entries()) {
    const relief = strokes[i * 2]!, foreground = strokes[i * 2 + 1]!;
    const start = line.segments[0]!;
    assert.ok(start.kind === "move");
    const glyph = plain.glyphs.find(g => g.unicode === "H" && g.baselineY > start.y && g.baselineY - start.y < 5)!;
    assert.ok(glyph);
    const sample = samples.find(sample => sample.size === glyph.fontSize)!;
    assert.deepEqual(rounded(relief.strokeColor), rounded({r: sample.relief, g: sample.relief, b: sample.relief}));
    assert.deepEqual(foreground.strokeColor, sample.foreground);
    // Effects keep the logical origin and glyph span; ordinary controls truncate layout widths.
    const foregroundStart = foreground.segments[0]!;
    assert.ok(foregroundStart.kind === "move");
    assert.ok(Math.abs(foregroundStart.x + 0.1 - start.x) < 1e-5);
    assert.ok(Math.abs(foregroundStart.y - start.y) < 1e-5);
    assert.equal(relief.strokeWidth, line.strokeWidth); assert.equal(foreground.strokeWidth, line.strokeWidth);
    assert.equal(relief.fillColor, undefined); assert.equal(foreground.fillColor, undefined);
    const offset = effect === "imprint" ? -0.3 : 0.3;
    for (const [j, segment] of relief.segments.entries()) {
      const point = foreground.segments[j]!;
      assert.ok((segment.kind === "move" || segment.kind === "line") && (point.kind === "move" || point.kind === "line"));
      assert.ok(Math.abs(segment.x - point.x - offset) < 0.00001);
      assert.ok(Math.abs(segment.y - point.y + offset) < 0.00001);
    }
  }
  for (const [i, glyph] of display.glyphs.filter(g => g.actualText !== "").entries()) {
    const original = plain.glyphs[i]!;
    assert.deepEqual(glyph.color, glyph.unicode === "H" && glyph.fontSize === 8 ? {r: 1, g: 1, b: 1} : original.color, "adjacent text keeps its color");
  }
});
