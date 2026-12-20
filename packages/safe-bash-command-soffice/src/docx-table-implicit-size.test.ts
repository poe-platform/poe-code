import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const size = (points?: number) => points === undefined ? "" : `<w:sz w:val="${points * 2}"/>`;
const defaults = (properties = "") => `<w:docDefaults><w:rPrDefault><w:rPr>${properties}</w:rPr></w:rPrDefault></w:docDefaults>`;
const run = (text: string, points?: number) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/><w:color w:val="3466A3"/>${size(points)}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (runs: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="0" w:right="0" w:firstLine="0"/><w:jc w:val="left"/></w:pPr>${runs}</w:p>`;
function source(styles: string | undefined, direct?: number, cells = [paragraph(run("Cell", direct))]) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${paragraph(run("Body", direct))}<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="3840"/><w:tblLayout w:type="fixed"/><w:tblBorders>${["top", "bottom", "left", "right", "insideH", "insideV"].map(edge => `<w:${edge} w:val="nil"/>`).join("")}</w:tblBorders><w:tblCellMar>${["top", "bottom", "left", "right"].map(edge => `<w:${edge} w:w="0" w:type="dxa"/>`).join("")}</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="3840"/></w:tblGrid>${cells.map(cell => `<w:tr><w:tc><w:tcPr><w:tcW w:type="dxa" w:w="3840"/></w:tcPr>${cell}</w:tc></w:tr>`).join("")}</w:tbl><w:p/><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1080" w:right="1080" w:top="3600" w:bottom="3600"/></w:sectPr></w:body></w:document>`),
    ...(styles === undefined ? {} : {"word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)})
  });
}
async function convert(input: Uint8Array, route: "command" | "sync" | "file") {
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"], original = input.slice();
  if (route === "sync") {
    const files = new Map([["/input.docx", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}
// Recorded @matbee/libreoffice-converter 2.7.2 WASM, Arial, 192pt table,
// zero cell padding, 180pt top / 54pt left margins. No oracle runs in tests.
// Explanatory LibreOffice core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// DomainMapper.cxx initializes OOXML at 11pt; StyleSheetTable.cxx initializes
// the character defaults imported by an explicit rPrDefault at 10pt.
const baselines = new Map([[10, [189.4, 200.9]], [11, [190.3, 202.95]], [14, [193.15, 209.25]]]);
const cases: [string, string, number][] = [
  ["empty styles", "", 11],
  ["empty docDefaults", "<w:docDefaults/>", 11],
  ["empty rPrDefault", "<w:docDefaults><w:rPrDefault/></w:docDefaults>", 10],
  ["empty rPr", defaults(), 10],
  ["color only", defaults('<w:color w:val="3466A3"/>'), 10],
  ["default 10", defaults(size(10)), 10],
  ["default 14", defaults(size(14)), 14],
  ["Normal 14", '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="28"/></w:rPr></w:style>', 14]
];
for (const route of ["command", "sync"] as const) {
  for (const [name, styles, implicit] of cases) for (const direct of [undefined, 11, 14])
    it(`retains the recorded document/cell size for ${name}/${direct ?? "implicit"} (${route})`, async () => {
      const pdf = await convert(source(styles, direct), route), expected = direct ?? implicit;
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), "BodyCell");
      assert.deepEqual(glyphs.map(g => g.fontSize), Array<number>(8).fill(expected));
      assert.ok(glyphs.every(g => g.fontName?.endsWith("LiberationSans")));
      assert.ok(glyphs.every(g => [g.color.r, g.color.g, g.color.b].map(value => Math.round(value * 255)).join() === "52,102,163"));
      for (const [index, baseline] of baselines.get(expected)!.entries()) {
        assert.ok(Math.abs(glyphs[index * 4]!.matrix[4] - 54.1) < 0.001);
        assert.ok(Math.abs(792 - glyphs[index * 4]!.baselineY - baseline) < 0.001);
      }
    });
  it(`retains size without a styles part (${route})`, async () => {
    const actual = await convert(source(undefined), route), explicit = await convert(source(undefined, 11), route);
    assert.deepEqual(actual.getPage(0).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontSize, g.matrix, g.fontName, g.color]), explicit.getPage(0).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontSize, g.matrix, g.fontName, g.color]));
  });
  it(`resolves an unformatted cell run before layout (${route})`, async () => {
    const actual = await convert(source("", undefined, [paragraph("<w:r><w:t>Cell</w:t></w:r>")]), route);
    const explicit = await convert(source("", undefined, [paragraph('<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>Cell</w:t></w:r>')]), route);
    const glyphs = actual.getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontSize, g.matrix, g.fontName]), explicit.getPage(0).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontSize, g.matrix, g.fontName]));
    assert.ok(glyphs.every(g => g.fontSize === 11));
  });
  it(`keeps implicit empty paragraphs, breaks, wrapping and following rows consistent with the document default (${route})`, async () => {
    const cells = (points?: number) => [paragraph("") + paragraph(run("Cell", points) + `<w:r><w:rPr>${size(points)}</w:rPr><w:br/><w:br/></w:r>` + run("Wide words ".repeat(8), points)) + paragraph(""), paragraph(run("Next", points))];
    const actual = await convert(source("", undefined, cells()), route), explicit = await convert(source("", 11, cells(11)), route);
    assert.deepEqual(actual.getPage(0).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontSize, g.matrix, g.fontName, g.color]), explicit.getPage(0).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontSize, g.matrix, g.fontName, g.color]));
  });
}
it("propagates the implicit table size through the file API", async () => {
  const pdf = await convert(source(""), "file");
  assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.fontSize), Array<number>(8).fill(11));
});
for (const failure of ["output limit", "cancel publication"]) it(`keeps implicit table source and destination atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = source(""), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}}, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
