import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { DocxRunFonts } from "./docx-run-font.js";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeCli, runSofficeFileCli } from "./index.js";

const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const face = (name: string) => `<w:rFonts w:ascii="${name}" w:hAnsi="${name}"/>`;
const defaults = (font: string) => `<w:docDefaults><w:rPrDefault><w:rPr>${face(font)}</w:rPr></w:rPrDefault></w:docDefaults>`;
const style = (id: string, font: string, type = "character", parent = "") => `<w:style w:styleId="${id}" w:type="${type}" w:default="${id === "Normal" || id === "Character" ? 1 : 0}"><w:name w:val="${id}"/>${parent ? `<w:basedOn w:val="${parent}"/>` : ""}<w:rPr>${face(font)}</w:rPr></w:style>`;
const paragraph = (properties = "") => `<w:p ${namespace}><w:r><w:rPr>${properties}</w:rPr><w:t>Arial override</w:t></w:r></w:p>`;

for (const [name, definitions, direct] of [
  ["paragraph style over document default", defaults("QAUnsupportedBase") + style("Normal", "Arial", "paragraph"), ""],
  ["character style over paragraph style", style("Normal", "QAUnsupportedBase", "paragraph") + style("Character", "Arial"), ""],
  ["direct run over character style", style("Normal", "Arial", "paragraph") + style("Base", "QAUnsupportedBase"), '<w:rStyle w:val="Base"/>' + face("Arial")],
  ["direct run over document default", defaults("QAUnsupportedBase"), face("Arial")],
  ["derived style over base style", defaults("QAUnsupportedBase") + style("Base", "QAUnsupportedBase", "paragraph") + style("Normal", "Arial", "paragraph", "Base"), ""],
  ["direct run over unresolved inherited theme", '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi"/></w:rPr></w:rPrDefault></w:docDefaults>', face("Arial")]
]) it(`selects ${name} before validating the font`, () => {
  const fonts = new DocxRunFonts(parseXml(`<w:styles ${namespace}>${definitions}</w:styles>`));
  const p = parseXml(paragraph(direct));
  assert.equal(fonts.resolve(p, p.children[0]!).fontFamily, "Arial");
});

it("resolves numbering overrides before validating document defaults", () => {
  const fonts = new DocxRunFonts(parseXml(`<w:styles ${namespace}>${defaults("QAUnsupportedBase")}</w:styles>`));
  assert.equal(fonts.numbering(parseXml(paragraph()), parseXml(`<w:lvl ${namespace}><w:rPr>${face("Arial")}</w:rPr></w:lvl>`)), "Arial");
});

it("rejects an unsupported effective default and cyclic style inheritance", () => {
  const p = parseXml(paragraph());
  assert.throws(() => new DocxRunFonts(parseXml(`<w:styles ${namespace}>${defaults("QAUnsupportedBase")}</w:styles>`)).resolve(p, p.children[0]!).fontFamily, {message: "Unsupported DOCX run font family"});
  assert.throws(() => new DocxRunFonts(parseXml(`<w:styles ${namespace}>${style("Normal", "Arial", "paragraph", "Normal")}</w:styles>`)).resolve(p, p.children[0]!).fontFamily, {message: "Invalid DOCX style inheritance cycle"});
});

type Route = "command" | "file" | "sync" | "async";
async function convert(input: Uint8Array, route: Route, failure?: "font" | "limit" | "cancel") {
  const original = input.slice(), previous = new TextEncoder().encode("existing PDF");
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
    if (failure === "cancel") controller.abort();
    const result = Promise.resolve().then(() => route === "sync" ? runSofficeCliSync(args, files)
      : route === "async" ? runSofficeCli(args, files)
      : route === "file" ? runSofficeFileCli(args, {filesystem: fs, ...io})
      : createSofficeCommand(failure === "limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
        fs, cwd: "/", env: {}, command: "soffice", signal: controller.signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...io
      }));
    if (failure === "limit" || failure === "cancel") await assert.rejects(result, failure === "limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    else {
      const completed = await result;
      if ("stderr" in completed && typeof completed.stderr === "string") stderr = completed.stderr;
      assert.equal(completed.exitCode, failure ? 1 : 0, stderr);
      if (failure) assert.ok(stderr.includes("Unsupported DOCX run font family"), stderr);
    }
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (failure) assert.deepEqual(output, previous);
    return output;
  } finally { await fs.destroy(); }
}

const generated = (definitions: string, direct = "") => createStoredZipArchive({
  "word/styles.xml": new TextEncoder().encode(`<w:styles ${namespace}>${definitions}</w:styles>`),
  "word/document.xml": new TextEncoder().encode(`<w:document ${namespace}><w:body>${paragraph(direct)}</w:body></w:document>`)
});
const overridden = (font: string) => generated(defaults(font) + style("Normal", "Arial", "paragraph"), face("Arial"));
for (const route of ["command", "file", "sync", "async"] as const) {
  it(`converts unused defaults with identical Arial layout (${route})`, async () => {
    const control = PdfDocument.load(await convert(overridden("Arial"), route));
    const actual = PdfDocument.load(await convert(overridden("QAUnsupportedBase"), route));
    assert.equal(actual.pageCount, 1);
    const glyphs = actual.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Arial override");
    assert.ok(glyphs.every(glyph => glyph.fontName?.endsWith("LiberationSans")));
    assert.deepEqual(glyphs, control.getPage(0).evaluateDisplayList().glyphs);
  });
  it(`rejects an effective unsupported font without replacing output (${route})`, async () => {
    await convert(generated(defaults("QAUnsupportedBase")), route, "font");
  });
}
for (const route of ["command", "sync"] as const) {
  for (const [name, definitions, direct] of [
    ["paragraph override", defaults("QAUnsupportedBase") + style("Normal", "Arial", "paragraph"), ""],
    ["derived paragraph override", defaults("QAUnsupportedBase") + style("Base", "QAUnsupportedBase", "paragraph") + style("Normal", "Arial", "paragraph", "Base"), ""],
    ["direct character override", style("Normal", "Arial", "paragraph") + style("Base", "QAUnsupportedBase"), '<w:rStyle w:val="Base"/>' + face("Arial")],
    ["derived character override", style("Normal", "Arial", "paragraph") + style("Base", "QAUnsupportedBase") + style("Character", "Arial", "character", "Base"), ""]
  ]) it(`renders ${name} with unused unsupported fonts (${route})`, async () => {
    const pdf = PdfDocument.load(await convert(generated(definitions!, direct), route));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Arial override");
    assert.ok(glyphs.every(glyph => glyph.fontName?.endsWith("LiberationSans")));
  });
}
for (const route of ["command", "sync"] as const) it(`uses a selected paragraph style instead of unused global defaults (${route})`, async () => {
  const input = createStoredZipArchive({
    "word/styles.xml": new TextEncoder().encode(`<w:styles ${namespace}>${defaults("QAUnsupportedBase")}${style("Selected", "Arial", "paragraph")}</w:styles>`),
    "word/document.xml": new TextEncoder().encode(`<w:document ${namespace}><w:body><w:p><w:pPr><w:pStyle w:val="Selected"/></w:pPr><w:r><w:t>Arial override</w:t></w:r></w:p></w:body></w:document>`)
  });
  const glyphs = PdfDocument.load(await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Arial override");
  assert.ok(glyphs.every(glyph => glyph.fontName?.endsWith("LiberationSans")));
});
for (const failure of ["limit", "cancel"] as const) it(`preserves input and existing output on ${failure}`, async () => {
  await convert(overridden("QAUnsupportedBase"), "command", failure);
});
