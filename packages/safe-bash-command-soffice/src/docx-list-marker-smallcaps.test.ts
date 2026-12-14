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

// Recorded LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2.
// Reduced capitals, font advances, and body baselines are independent reference data.
const reference: {name: string; glyphs: {text: string; x: number; y: number; size: number}[]}[] = JSON.parse(
  readFileSync(new URL("./fixtures/docx-list-marker-smallcaps/reference.json", import.meta.url), "utf8"));
for (const route of routes) for (const expected of reference) it(`preserves DOCX numbering small caps ${expected.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-list-marker-smallcaps/list-caps-next-smallCaps-${expected.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0), {glyphs} = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(glyphs.map(g => g.unicode).join(""), expected.glyphs.map(g => g.text).join(""));
  assert.equal(glyphs.length, expected.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const recorded = expected.glyphs[index]!;
    assert.equal(glyph.fontName, "LiberationSans");
    assert.ok(Math.abs(glyph.fontSize - recorded.size) < 0.001);
    // The recorded body-small-caps controls already differ by up to 0.45pt.
    assert.ok(Math.abs(glyph.matrix[4] - recorded.x) < (expected.name === "plain" || expected.name === "level" ? 0.2 : 0.5), `advance ${index}: ${glyph.matrix[4]} vs ${recorded.x}`);
    assert.ok(Math.abs(glyph.baselineY - recorded.y) < 0.001);
  }
});

for (const route of ["sync", "command"] as const) it(`keeps a level reset identical to body-only small caps (${route})`, async () => {
  const pages = [];
  for (const name of ["reset", "body-direct"]) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-list-marker-smallcaps/list-caps-next-smallCaps-${name}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    pages.push(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => ({
      text: glyph.unicode, font: glyph.fontName, size: glyph.fontSize, matrix: glyph.matrix, baseline: glyph.baselineY
    })));
  }
  assert.deepEqual(pages[0], pages[1]);
});

function document(suffix = "space", alignment = "left", language = "tr-TR") {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const level = (caps: string, language = "") => `<w:lvl w:ilvl="0"><w:start w:val="25"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="iMi ß %1)"/><w:lvlJc w:val="${alignment}"/><w:suff w:val="${suffix}"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="28"/>${caps}${language}</w:rPr></w:lvl>`;
  const paragraph = (id: number) => `<w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:numId w:val="${id}"/></w:numPr></w:pPr><w:r><w:rPr><w:smallCaps w:val="0"/></w:rPr><w:t>Body words wrap onto another line and END</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${paragraph(1)}${paragraph(1)}${paragraph(1)}${paragraph(2)}${paragraph(3)}${paragraph(4)}<w:sectPr><w:pgSz w:w="7200" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${namespace}><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:smallCaps/><w:lang w:val="${language}"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1">${level('<w:smallCaps w:val="1"/>')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="25"/>${level('<w:smallCaps w:val="0"/>')}</w:lvlOverride></w:num><w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="25"/>${level('')}</w:lvlOverride></w:num><w:num w:numId="4"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="25"/>${level('<w:smallCaps/>', '<w:lang w:val="en-US"/>')}</w:lvlOverride></w:num></w:numbering>`)
  });
}

for (const route of ["command", "sync"] as const)
for (const suffix of ["space", "nothing", "tab"]) for (const alignment of route === "sync" ? ["right"] : ["left", "center", "right"]) it(`preserves inherited language, overrides, counters and wrapping with ${suffix}, ${alignment} (${route})`, async () => {
  const pdf = await convert(document(suffix, alignment), route), {glyphs} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  const markers = lines.filter(line => line.some(g => g.unicode === ")"));
  const expected = ["İMİ ẞ Y)", "İMİ ẞ Z)", "İMİ ẞ AA)", "iMi ß y)", "İMİ ẞ Y)", "IMI ẞ Y)"];
  assert.equal(markers.length, expected.length);
  for (const [index, line] of markers.entries()) {
    const label = line.slice(0, line.findIndex(g => g.unicode === ")") + 1);
    assert.equal(label.map(g => g.unicode).join(""), expected[index]);
    const source = index === 1 ? "iMi ß z)" : index === 2 ? "iMi ß aa)" : "iMi ß y)";
    for (const [offset, glyph] of label.entries()) {
      const small = index !== 3 && ["i", "ß", "y", "z", "a"].includes(source[offset]!);
      assert.ok(Math.abs(glyph.fontSize - (small ? 11.2 : 14)) < 0.001);
      assert.equal(glyph.fontName, "LiberationMono");
    }
    const width = label.reduce((sum, glyph) => sum + glyph.fontSize * 0.6, 0) + Number(suffix === "space") * 8.4;
    const left = 90 - width / (alignment === "center" ? 2 : 1);
    assert.ok(Math.abs(label[0]!.matrix[4] - (alignment === "left" ? 90 : left) - 0.1) < 0.001);
  }
  assert.ok(lines.length > markers.length);
  for (const line of lines.filter(line => !markers.includes(line))) assert.equal(line[0]!.matrix[4], 108.1);
  assert.equal(glyphs.filter(g => g.unicode === "B").length, 6);
  assert.equal(glyphs.filter(g => g.unicode === "o").length, 30);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`preserves small-caps list source and existing PDF on ${failure}`, async t => {
  const input = document(), previous = encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel numbering small caps");
  let cancelled = false;
  if (failure === "cancel") {
    const attribute = OfficeXml.prototype.attribute;
    t.mock.method(OfficeXml.prototype, "attribute", async function (this: OfficeXml, ...args: Parameters<typeof attribute>) {
      const result = await attribute.apply(this, args);
      if (await this.name(args[0].name) === "smallCaps") { cancelled = true; controller.abort(reason); }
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
