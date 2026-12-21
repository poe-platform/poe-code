import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const cases = [
  { paragraph: "", character: "", direct: "", underlined: true },
  { paragraph: "Child", character: "", direct: "", underlined: true },
  { paragraph: "Selected", character: "", direct: "", underlined: true },
  { paragraph: "Plain", character: "", direct: "", underlined: false },
  { paragraph: "Reset", character: "", direct: "", underlined: false },
  { paragraph: "Child", character: "CharOff", direct: "", underlined: false },
  { paragraph: "Plain", character: "CharChild", direct: "", underlined: true },
  { paragraph: "Child", character: "CharPass", direct: "", underlined: true },
  { paragraph: "Child", character: "CharChild", direct: "none", underlined: false },
  { paragraph: "Child", character: "CharChild", direct: "0", underlined: false },
  { paragraph: "Child", character: "CharOff", direct: "single", underlined: true }
];
function fixture(mode: "inherited" | "direct" | "plain") {
  const underline = (value: string) => value ? `<w:u w:val="${value}"/>` : "";
  const style = (type: string, name: string, base: string, value = "") =>
    `<w:style w:type="${type}" w:styleId="${name}"${name === "Normal" ? ' w:default="1"' : ""}><w:name w:val="${name}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${mode === "inherited" ? underline(value) : ""}</w:rPr></w:style>`;
  const paragraphs = cases.map(({paragraph, character, direct, underlined}, index) => `<w:p><w:pPr>${paragraph ? `<w:pStyle w:val="${paragraph}"/>` : ""}</w:pPr><w:r><w:rPr>${character ? `<w:rStyle w:val="${character}"/>` : ""}<w:sz w:val="${index % 2 ? 40 : 22}"/>${underline(mode === "inherited" ? direct : mode === "direct" && underlined ? "single" : "none")}</w:rPr><w:t>HH HH</w:t></w:r></w:p>`).join("");
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${paragraphs}</w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/></w:rPr></w:rPrDefault></w:docDefaults>${
      style("paragraph", "Normal", "", "single") + style("paragraph", "Base", "Normal") + style("paragraph", "Child", "Base") +
      style("paragraph", "Selected", "", "single") + style("paragraph", "Plain", "", "none") + style("paragraph", "Reset", "Normal", "none") +
      style("character", "CharOff", "", "none") + style("character", "CharOn", "", "single") + style("character", "CharChild", "CharOn") + style("character", "CharPass", "")}</w:styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async") {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let output: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    output = await readFuseFile(fs, "/input.pdf");
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}
const layout = (display: Awaited<ReturnType<typeof convert>>) => display.glyphs.map(({unicode, matrix, advanceWidth, fontName, fontSize, color}) => ({
  unicode, matrix: matrix.map(value => Math.round(value * 1e6) / 1e6), advanceWidth: Math.round(advanceWidth * 1e6) / 1e6, fontName, fontSize, color
}));
for (const route of ["command", "sync"] as const) it(`inherits body single underline with style precedence and direct resets (${route})`, async () => {
  const actual = await convert(fixture("inherited"), route), direct = await convert(fixture("direct"), route), plain = await convert(fixture("plain"), route);
  assert.deepEqual(layout(actual), layout(direct));
  assert.deepEqual(layout(actual), layout(plain));
  assert.deepEqual(actual.paths, direct.paths, "inheritance preserves direct underline geometry");
  assert.equal(plain.paths.length, 0);
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "HH HH".repeat(cases.length));
  for (const [index, glyph] of actual.glyphs.entries()) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      return start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - glyph.fontSize / 4;
    });
    assert.equal(strokes.length, Number(cases[Math.floor(index / 5)]!.underlined), `case ${Math.floor(index / 5)}, glyph ${glyph.unicode}`);
    for (const stroke of strokes) {
      const start = stroke.segments[0]!;
      assert.ok(start.kind === "move");
      // Liberation Sans single underline metrics, including the internal space.
      assert.equal(stroke.strokeWidth, glyph.fontSize === 11 ? 0.6 : 1.1);
      assert.ok(Math.abs(start.y - glyph.baselineY + (glyph.fontSize === 11 ? 1.2 : 2.2)) < 0.001);
    }
  }
});
for (const route of ["file", "async"] as const) it(`preserves inherited body underlines through ${route}`, async () => {
  assert.deepEqual(await convert(fixture("inherited"), route), await convert(fixture("inherited"), "command"));
});

function missingKindFixture(bare: boolean, font: string) {
  const paragraphs = ["plain", "character", "paragraph", "default"].flatMap(context =>
    ["inherit", "single", "none"].map(direct => {
      const inherited = context === "default";
      const properties = direct === "inherit" ? (bare ? "<w:u/>" : "") : `<w:u w:val="${direct}"/>`;
      return `<w:p><w:pPr><w:pStyle w:val="${context === "paragraph" ? "Double" : inherited ? "Default" : "Plain"}"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${font}"/><w:sz w:val="24"/><w:kern w:val="0"/>${context === "character" ? '<w:rStyle w:val="DoubleChar"/>' : ""}${properties}</w:rPr><w:t>HH HH</w:t></w:r></w:p>`;
    })).join("");
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${paragraphs}</w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:u w:val="double"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Plain"><w:rPr><w:u w:val="none"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Default"/><w:style w:type="paragraph" w:styleId="Double"><w:basedOn w:val="Plain"/><w:rPr><w:u w:val="double"/></w:rPr></w:style><w:style w:type="character" w:styleId="DoubleChar"><w:name w:val="DoubleChar"/><w:rPr><w:u w:val="double"/></w:rPr></w:style></w:styles>`)
  });
}
for (const route of ["command", "sync", "async", "file"] as const) it(`preserves missing underline kind and explicit overrides (${route})`, async () => {
  for (const font of route === "command" || route === "sync" ? ["Arial", "Times New Roman", "Courier New"] : ["Arial"]) {
    const control = await convert(missingKindFixture(false, font), route);
    const actual = await convert(missingKindFixture(true, font), route);
    assert.deepEqual(layout(actual), layout(control));
    assert.deepEqual(actual.paths, control.paths, `${font}: bare underline must preserve inherited geometry`);
    for (let row = 0; row < 12; row++) {
      const glyph = actual.glyphs[row * 5]!;
      const levels = new Set(actual.paths.flatMap(path => path.segments.filter(segment =>
        segment.kind === "move" && segment.y < glyph.baselineY && segment.y > glyph.baselineY - 3
      ).map(segment => segment.kind === "move" ? segment.y : 0)));
      assert.equal(levels.size, row % 3 === 2 ? 0 : row % 3 === 1 ? 1 : row < 3 ? 0 : 2, `row ${row}`);
    }
  }
});
for (const route of ["command", "sync"] as const) it(`inherits through bare style properties without dropping paint (${route})`, async () => {
  const input = (bare: boolean) => createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${["plain", "paragraph", "character"].map(context => `<w:p><w:pPr>${context === "paragraph" ? '<w:pStyle w:val="Child"/>' : ""}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/>${context === "character" ? '<w:rStyle w:val="ChildChar"/>' : ""}${bare ? '<w:u w:color="0000FF"/>' : context === "plain" ? "" : '<w:u w:val="double" w:color="0000FF"/>'}</w:rPr><w:t>HH HH</w:t></w:r></w:p>`).join("")}</w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr>${bare ? '<w:u/>' : ""}</w:rPr></w:rPrDefault></w:docDefaults>${["paragraph", "character"].map(type => {
      const suffix = type === "character" ? "Char" : "";
      return `<w:style w:type="${type}" w:styleId="Base${suffix}"><w:name w:val="Base${suffix}"/><w:rPr><w:u w:val="double"/></w:rPr></w:style><w:style w:type="${type}" w:styleId="Child${suffix}"><w:name w:val="Child${suffix}"/><w:basedOn w:val="Base${suffix}"/><w:rPr>${bare ? '<w:u/>' : ""}</w:rPr></w:style>`;
    }).join("")}</w:styles>`)
  });
  const actual = await convert(input(true), route), control = await convert(input(false), route);
  assert.deepEqual(layout(actual), layout(control));
  assert.deepEqual(actual.paths, control.paths);
  assert.ok(actual.paths.length > 0);
  for (const path of actual.paths) assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
});
