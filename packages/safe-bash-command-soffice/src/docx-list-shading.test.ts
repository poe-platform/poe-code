import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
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

// Recorded LibreOffice WASM 24.8.8.0.0 (@matbee/libreoffice-converter 2.7.2).
const reference = JSON.parse(readFileSync(new URL("./fixtures/docx-list-shading/reference.json", import.meta.url), "utf8")) as Record<string, {glyphs: [string, number, number, number][]; rectangles: number[][]}>;
for (const suffix of ["space", "tab", "nothing"]) for (const route of routes.filter(route => suffix === "tab" || route === "sync" || route === "command")) it(`retains numbering shading with ${suffix} suffix (${route})`, async () => {
  const load = (style: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-list-shading/${style}-${suffix}.docx`, import.meta.url)));
  const pdf = await convert(load("shading"), route), control = await convert(load("none"), route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), {glyphs, paths} = page.evaluateDisplayList();
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.deepEqual(glyphs, control.getPage(0).evaluateDisplayList().glyphs, "shading preserves text, fonts, counters and layout");
  assert.equal(control.getPage(0).evaluateDisplayList().paths.length, 0);
  const recorded = reference[suffix]!;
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
    assert.deepEqual(path.fillColor, {r: 0, g: 1, b: 1});
    const points = path.segments.flatMap(segment => segment.kind === "rect" ? [{x: segment.x, y: segment.y}, {x: segment.x + segment.width, y: segment.y + segment.height}] : "x" in segment && "y" in segment ? [segment] : []);
    return [Math.min(...points.map(p => p.x)), Math.min(...points.map(p => p.y)), Math.max(...points.map(p => p.x)), Math.max(...points.map(p => p.y))];
  });
  assert.equal(rectangles.length, suffix === "tab" ? 6 : 3, "shading includes a separate tab filler");
  for (const [index, actual] of rectangles.entries()) for (let axis = 0; axis < 4; axis++) {
    assert.ok(Math.abs(actual[axis]! - recorded.rectangles[index]![axis]!) < 0.15, `rectangle ${index}: ${actual}`);
  }
});

const cyan = '<w:shd w:val="clear" w:fill="00FFFF"/>';
const reset = '<w:shd w:val="nil"/>';
const cases = [
  ["", cyan, "", true],
  [cyan, "", "", true],
  [cyan, reset, "", false],
  [cyan, '<w:shd w:val="clear" w:fill="auto"/>', "", false],
  [cyan, '<w:shd w:val="clear"/>', "", false],
  ["", "", "", false],
  ["", cyan, reset, false],
  ["", "", cyan, true]
] as const;
function document(suffix = "tab") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const level = (properties: string) => `<w:lvl w:ilvl="0"><w:start w:val="9"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:suff w:val="${suffix}"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="720"/></w:tabs><w:ind w:left="720"/></w:pPr><w:rPr>${properties}</w:rPr></w:lvl>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${cases.map((_, index) => `<w:p><w:pPr><w:pStyle w:val="S${index}"/><w:numPr><w:numId w:val="${index + 1}"/></w:numPr></w:pPr><w:r><w:rPr>${reset}</w:rPr><w:t>Body</w:t></w:r></w:p>`).join("")}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>${cases.map(([paragraph], index) => `<w:style w:type="paragraph" w:styleId="Base${index}"><w:name w:val="Base${index}"/><w:rPr>${paragraph}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="S${index}"><w:name w:val="S${index}"/><w:basedOn w:val="Base${index}"/></w:style>`).join("")}</w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${ns}>${cases.map(([, properties, override], index) => `<w:abstractNum w:abstractNumId="${index + 1}">${level(properties)}</w:abstractNum><w:num w:numId="${index + 1}"><w:abstractNumId w:val="${index + 1}"/>${override ? `<w:lvlOverride w:ilvl="0">${level(override)}</w:lvlOverride>` : ""}</w:num>`).join("")}</w:numbering>`)
  });
}

for (const route of ["sync", "command"] as const) for (const suffix of ["space", "nothing", "tab"])
  it(`resolves inherited shading, explicit no-fill, and level overrides with ${suffix} (${route})`, async () => {
    const {glyphs, paths} = (await convert(document(suffix), route)).getPage(0).evaluateDisplayList();
    const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
    assert.equal(lines.length, cases.length);
    for (const [index, line] of lines.entries()) {
      assert.equal(line.filter(g => g.unicode.trim()).map(g => g.unicode).join(""), "9.Body");
      const rectangles = paths.filter(path => path.segments.some(p => p.kind === "rect" && p.y < line[0]!.baselineY && p.y + p.height > line[0]!.baselineY));
      assert.equal(rectangles.length, cases[index]![3] ? suffix === "tab" ? 2 : 1 : 0, `case ${index}`);
      for (const path of rectangles) {
        assert.deepEqual(path.fillColor, {r: 0, g: 1, b: 1});
        assert.ok(path.segments.every(p => !("x" in p) || p.x + (p.kind === "rect" ? p.width : 0) <= line.find(g => g.unicode === "B")!.matrix[4] + 0.001), "shading does not leak into body text");
      }
    }
  });

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`preserves shaded-list source and existing PDF on ${failure}`, async t => {
  const input = document(), previous = encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel numbering shading");
  let cancelled = false;
  if (failure === "cancel") {
    const attribute = OfficeXml.prototype.attribute;
    t.mock.method(OfficeXml.prototype, "attribute", async function (this: OfficeXml, ...args: Parameters<typeof attribute>) {
      const result = await attribute.apply(this, args);
      if (await this.name(args[0].name) === "shd") { cancelled = true; controller.abort(reason); }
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

for (const route of ["sync", "command"] as const) it(`keeps highlight on labels and shading on their tab fillers (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-list-shading/shading-tab.docx", import.meta.url)));
  const entries = Object.fromEntries(readZipArchiveEntries(input));
  const numbering = new TextDecoder().decode(entries["word/numbering.xml"]);
  entries["word/numbering.xml"] = encode(numbering.replace("</w:rPr>", '<w:highlight w:val="yellow"/></w:rPr>'));
  const {glyphs, paths} = (await convert(createStoredZipArchive(entries), route)).getPage(0).evaluateDisplayList();
  assert.equal(paths.length, 6);
  assert.equal(paths.filter(p => p.fillColor?.r === 1 && p.fillColor.g === 1 && p.fillColor.b === 0).length, 3);
  assert.equal(paths.filter(p => p.fillColor?.r === 0 && p.fillColor.g === 1 && p.fillColor.b === 1).length, 3);
  assert.deepEqual(glyphs, (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs);
});
