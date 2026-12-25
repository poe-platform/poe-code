import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, type PdfEvaluatedPath } from "@poe-code/pdf-ast";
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

function bounds(path: PdfEvaluatedPath) {
  const points = path.segments.flatMap(segment => segment.kind === "rect" ? [[segment.x, segment.y], [segment.x + segment.width, segment.y + segment.height]]
    : segment.kind === "move" || segment.kind === "line" ? [[segment.x, segment.y]] : []);
  return [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
}

// Recorded LibreOffice WASM 24.8.8.0.0 (@matbee/libreoffice-converter 2.7.2).
const reference = JSON.parse(readFileSync(new URL("./fixtures/docx-list-highlight/wasm.json", import.meta.url), "utf8")) as Record<string, {glyphs: [string, number, number, number][]; rectangles: number[][]}>;
for (const suffix of ["space", "tab", "nothing"]) for (const route of suffix === "space" ? routes : ["sync", "file"] as const) it(`retains numbering highlight with ${suffix} suffix (${route})`, async () => {
  const load = (style: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-list-highlight/${style}-${suffix}.docx`, import.meta.url)));
  const pdf = await convert(load("highlight"), route), control = await convert(load("none"), route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), {glyphs, paths} = page.evaluateDisplayList();
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.deepEqual(glyphs, control.getPage(0).evaluateDisplayList().glyphs, "highlight preserves text, fonts, counters and layout");
  assert.equal(control.getPage(0).evaluateDisplayList().paths.length, 0);
  const recorded = reference[`highlight-${suffix}`]!;
  const ink = glyphs.filter(g => g.unicode.trim());
  assert.equal(ink.length, recorded.glyphs.length);
  for (const [index, glyph] of ink.entries()) {
    const [text, x, y, size] = recorded.glyphs[index]!;
    assert.equal(glyph.unicode, text); assert.equal(glyph.fontSize, size);
    assert.equal(glyph.fontName, "LiberationSans");
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.15);
    assert.ok(Math.abs(glyph.baselineY - y) < 0.001);
  }
  const rectangles = paths.map(path => {
    assert.deepEqual(path.fillColor, {r: 1, g: 1, b: 0});
    return bounds(path);
  });
  assert.equal(rectangles.length, 3, "one highlight rectangle per label");
  for (const [index, actual] of rectangles.entries()) for (let axis = 0; axis < 4; axis++) {
    assert.ok(Math.abs(actual[axis]! - recorded.rectangles[index]![axis]!) < 0.15, `rectangle ${index}: ${actual}`);
  }
});

function document(suffix = "space") {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const level = (index: number, highlight: string) => `<w:lvl w:ilvl="${index}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${index ? "%1.%2)" : "%1)"}"/><w:suff w:val="${suffix}"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="28"/><w:i/><w:u w:val="single"/>${highlight}</w:rPr></w:lvl>`;
  const paragraph = (id: number, index = 0) => `<w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:numId w:val="${id}"/><w:ilvl w:val="${index}"/></w:numPr></w:pPr><w:r><w:rPr><w:highlight w:val="none"/></w:rPr><w:t>Body words wrap onto another line and END</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${paragraph(1)}${paragraph(1, 1)}${paragraph(1, 1)}${paragraph(1)}${paragraph(2)}${paragraph(3)}${paragraph(4)}<w:sectPr><w:pgSz w:w="5760" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${namespace}><w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:highlight w:val="yellow"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1">${level(0, '<w:highlight w:val="yellow"/>')}${level(1, '')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="9"/></w:lvlOverride></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/>${level(0, '<w:highlight w:val="none"/>')}</w:lvlOverride></w:num><w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/>${level(0, '')}</w:lvlOverride></w:num><w:num w:numId="4"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/>${level(0, '<w:highlight w:val="cyan"/>')}</w:lvlOverride></w:num></w:numbering>`)
  });
}

for (const route of ["sync", "file"] as const) it(`resolves inherited, overridden and reset label highlights without body leakage (${route})`, async () => {
  const pdf = await convert(document(), route), {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  const markers = lines.filter(line => line.some(g => g.unicode === ")"));
  assert.equal(markers.length, 7);
  assert.ok(lines.length > markers.length, "body wraps");
  const expected = ["9)", "9.1)", "9.2)", "10)", "1)", "1)", "1)"];
  const backgrounds = paths.filter(path => path.fillColor);
  assert.equal(backgrounds.length, 6);
  for (const [index, line] of markers.entries()) {
    const label = line.slice(0, line.findIndex(g => g.unicode === ")") + 1);
    assert.equal(label.map(g => g.unicode).join(""), expected[index]);
    assert.ok(label.every(g => g.fontSize === 14 && g.fontName === "LiberationMono-Italic"));
    const covered = backgrounds.filter(path => bounds(path)[1]! < label[0]!.baselineY && bounds(path)[3]! > label[0]!.baselineY);
    assert.equal(covered.length, index === 4 ? 0 : 1);
    for (const path of covered) {
      assert.deepEqual(path.fillColor, index === 6 ? {r: 0, g: 1, b: 1} : {r: 1, g: 1, b: 0});
      const xs = [bounds(path)[0]!, bounds(path)[2]!];
      assert.ok(Math.abs(Math.min(...xs) - (label[0]!.matrix[4] - 0.1)) < 0.001);
      assert.ok(Math.abs(Math.max(...xs) - (label[0]!.matrix[4] - 0.1 + (label.length + 1) * 8.4)) < 0.05001, "highlight endpoint rounds to a twip");
    }
  }
  assert.ok(paths.some(path => path.strokeColor), "unrelated numbering underline remains");
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`keeps source, output sentinel and scratch cleanup on ${failure}`, async t => {
  const input = document(), previous = encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel numbering highlight");
  let cancelled = false;
  if (failure === "cancel") {
    const attribute = OfficeXml.prototype.attribute;
    t.mock.method(OfficeXml.prototype, "attribute", async function (this: OfficeXml, ...args: Parameters<typeof attribute>) {
      const result = await attribute.apply(this, args);
      if (await this.name(args[0].name) === "highlight") { cancelled = true; controller.abort(reason); }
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

it("keeps highlighted small-cap label advances independent of retained paint storage", async () => {
  const pages: {text: string; font: string; size: number; x: number; y: number}[][] = [];
  for (const route of ["sync", "file"] as const) for (const highlighted of [false, true]) {
    const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const input = createStoredZipArchive({
      "word/styles.xml": encode(`<w:styles ${namespace}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`),
      "word/document.xml": encode(`<w:document ${namespace}><w:body><w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Body</w:t></w:r></w:p></w:body></w:document>`),
      "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="item %1)"/><w:suff w:val="space"/><w:rPr><w:smallCaps/>${highlighted ? '<w:highlight w:val="yellow"/>' : ''}</w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`)
    });
    const display = (await convert(input, route)).getPage(0).evaluateDisplayList();
    assert.equal(display.paths.length > 0, highlighted);
    pages.push(display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, x: g.matrix[4], y: g.baselineY})));
  }
  for (const page of pages) {
    assert.equal(page.length, pages[0]!.length);
    for (const [index, glyph] of page.entries()) {
      const expected = pages[0]![index]!;
      assert.deepEqual([glyph.text, glyph.font, glyph.size], [expected.text, expected.font, expected.size]);
      assert.ok(Math.abs(glyph.x - expected.x) < 0.00001 && Math.abs(glyph.y - expected.y) < 0.00001, "paint must not overwrite the label advance");
    }
  }
});
