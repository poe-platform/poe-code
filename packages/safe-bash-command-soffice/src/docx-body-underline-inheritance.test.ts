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
