import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { OfficeXml } from "./retained-office-xml.js";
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
const reference: {name: string; glyphs: [string, number, number, number, string][]}[] = JSON.parse(
  readFileSync(new URL("./fixtures/docx-list-marker-scripts/reference.json", import.meta.url), "utf8"));
for (const expected of reference) for (const route of expected.name === "super-space" ? routes : ["sync", "command"] as const)
it(`renders numbering scripts ${expected.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-list-marker-scripts/${expected.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0);
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], [612, 792]);
  const glyphs = page.evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.length, expected.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const [text, x, y, size, font] = expected.glyphs[index]!;
    assert.equal(glyph.unicode, text);
    assert.equal(glyph.fontName, font);
    assert.ok(Math.abs(glyph.fontSize - size) < 0.001, `size ${index}: ${glyph.fontSize} vs ${size}`);
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.2, `x ${index}: ${glyph.matrix[4]} vs ${x}`);
    // The shared script metrics differ from the reference superscript rise by 0.1pt.
    const baselineTolerance = expected.name.startsWith("super-") && size < 11 ? 0.15 : 0.001;
    assert.ok(Math.abs(glyph.baselineY - y) < baselineTolerance, `baseline ${index}: ${glyph.baselineY} vs ${y}`);
  }
});

const encode = (text: string) => new TextEncoder().encode(text);
function document(suffix = "space", alignment = "left", inheritance = "paragraph") {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const inherited = '<w:vertAlign w:val="superscript"/>';
  const level = (script: string) => `<w:lvl w:ilvl="0"><w:start w:val="9"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1)"/><w:lvlJc w:val="${alignment}"/><w:suff w:val="${suffix}"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="28"/><w:b/><w:i/><w:color w:val="008000"/><w:strike/>${script ? `<w:vertAlign w:val="${script}"/>` : ""}</w:rPr></w:lvl>`;
  const paragraph = (id: number) => `<w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:numId w:val="${id}"/></w:numPr></w:pPr><w:r><w:rPr><w:vertAlign w:val="baseline"/></w:rPr><w:t>Body words wrap onto another line and END</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${[1, 1, 2, 3, 4].map(paragraph).join("")}<w:sectPr><w:pgSz w:w="7200" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${namespace}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/>${inheritance === "defaults" ? inherited : ""}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr>${inheritance === "paragraph" ? inherited : ""}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1">${level("superscript")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>${[[2, "subscript"], [3, "baseline"], [4, ""]].map(([id, script]) => `<w:num w:numId="${id}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="9"/>${level(String(script))}</w:lvlOverride></w:num>`).join("")}</w:numbering>`)
  });
}

for (const route of ["command", "sync"] as const) for (const suffix of ["space", "nothing", "tab"])
for (const alignment of route === "sync" ? ["right"] : ["left", "center", "right"])
it(`keeps script inheritance, reset, fonts, alignment and wrapping: ${suffix}, ${alignment} (${route})`, async () => {
  const pdf = await convert(document(suffix, alignment), route), {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  const labels = glyphs.filter(g => g.fontName === "LiberationMono-BoldItalic");
  assert.equal(labels.map(g => g.unicode).join("").split(" ").join(""), "9)10)9)9)9)");
  const bodies = glyphs.filter(g => g.unicode === "B");
  assert.equal(bodies.length, 5);
  let start = 0;
  for (const [index, body] of bodies.entries()) {
    const end = labels.findIndex((g, i) => i >= start && g.unicode === ")"), label = labels.slice(start, end + 1);
    start = end + 1;
    while (labels[start]?.unicode === " ") start++;
    const size = index === 3 ? 14 : 8.1;
    assert.ok(label.every(g => Math.abs(g.fontSize - size) < 0.001));
    assert.ok(label.every(g => g.baselineY === label[0]!.baselineY));
    const rise = label[0]!.baselineY - body.baselineY;
    assert.ok(index === 3 ? Math.abs(rise) < 0.001 : index === 2 ? rise < 0 : rise > 0, `label ${index} rise ${rise}`);
    const width = (label.length + Number(suffix === "space")) * size * 0.6;
    const expectedX = 90.1 - (alignment === "left" ? 0 : width / (alignment === "center" ? 2 : 1));
    assert.ok(Math.abs(label[0]!.matrix[4] - expectedX) < 0.05, `aligned label ${index}: ${label[0]!.matrix[4]} vs ${expectedX}`);
    assert.equal(body.fontSize, 11);
    assert.equal(body.fontName, "LiberationSans");
  }
  assert.ok(paths.length >= 5, "marker strike styling is preserved");
  const bodyGlyphs = glyphs.filter(g => g.fontName === "LiberationSans");
  const lines = [...new Set(bodyGlyphs.map(g => g.baselineY))].map(y => bodyGlyphs.filter(g => g.baselineY === y));
  assert.ok(lines.length > bodies.length, "body wraps");
  for (const line of lines.filter(line => line[0]!.unicode !== "B")) assert.equal(line[0]!.matrix[4], 108.1);
  assert.equal(bodyGlyphs.map(g => g.unicode).join("").split(" ").join(""), "BodywordswrapontoanotherlineandEND".repeat(5));
});

for (const route of ["sync", "command"] as const) it(`resolves document-default and paragraph-chain scripts identically (${route})`, async () => {
  const inherited = await convert(document(), route), defaults = await convert(document("space", "left", "defaults"), route);
  assert.deepEqual(inherited.getPage(0).evaluateDisplayList(), defaults.getPage(0).evaluateDisplayList());
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`preserves scripted source and existing PDF on ${failure}`, async t => {
  const input = document(), previous = encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel numbering scripts");
  let cancelled = false;
  if (failure === "cancel") {
    const attribute = OfficeXml.prototype.attribute;
    t.mock.method(OfficeXml.prototype, "attribute", async function (this: OfficeXml, ...args: Parameters<typeof attribute>) {
      const result = await attribute.apply(this, args);
      if (await this.name(args[0].name) === "vertAlign") { cancelled = true; controller.abort(reason); }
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
