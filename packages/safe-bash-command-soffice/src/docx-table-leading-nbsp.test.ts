import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync } from "./index.js";
import measurements from "./fixtures/docx-nbsp-tracking/table-leading.json" with {type: "json"};

const parts = Object.fromEntries(readZipArchiveEntries(await readFile(new URL("./fixtures/docx-nbsp-tracking/table.docx", import.meta.url))));
const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, font = "Arial", properties = "", space = 'xml:space="preserve"') =>
  `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}" w:cs="${font}"/><w:spacing w:val="0"/><w:sz w:val="24"/><w:u w:val="none"/>${properties}</w:rPr><w:t ${space}>${text}</w:t></w:r>`;
function document(paragraphs: string, body = false) {
  const content = body ? paragraphs : `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${paragraphs}</w:tc></w:tr></w:tbl>`;
  return createStoredZipArchive({...parts, "word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="${namespace}"><w:body>${content}<w:p>${run("Second body paragraph.")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="720" w:footer="720" w:gutter="0"/><w:cols w:space="720"/><w:docGrid w:linePitch="360"/></w:sectPr></w:body></w:document>`)});
}
async function convert(input: Uint8Array, sync: boolean) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    const result = sync ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(sync ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded actual Matbee converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 Emscripten. No runtime oracle is used by these tests.
for (const sync of [false, true]) for (const sample of measurements)
it(`retains recorded table leading blanks: ${sample.id} (sync=${sync})`, async () => {
  const family = sample.font === "LiberationSans" ? "Arial" : sample.font === "LiberationSerif" ? "Times New Roman" : "Courier New";
  const actual = await convert(document(`<w:p><w:pPr><w:jc w:val="left"/></w:pPr>${run(sample.text, family)}</w:p>`, sample.id.endsWith("body-leading")), sync);
  const first = actual.glyphs.filter(g => 792 - g.baselineY < 90);
  assert.equal(first.map(g => g.unicode).join(""), sample.text);
  for (const [index, glyph] of first.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.025, `${glyph.unicode} x=${glyph.matrix[4]}, expected ${sample.x[index]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - sample.y) < 0.001);
    assert.equal(glyph.fontName.split("+").at(-1), sample.font);
    assert.equal(glyph.fontSize, 12);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
  const following = actual.glyphs.filter(g => 792 - g.baselineY > 90);
  assert.equal(following.map(g => g.unicode).join(""), "Second body paragraph.");
  assert.ok(Math.abs(792 - following[0]!.baselineY - sample.followingY) < 0.001);
  assert.equal(actual.paths.length, 0);
});

for (const [name, paragraphs, expected] of [
  ["default XML spaces", `<w:p>${run(" &#160;HH \r\n", "Arial", "", "")}</w:p>`, "\u00a0HH"],
  ["explicit XML default", `<w:p xml:space="preserve">${run(" &#160;HH ", "Arial", "", 'xml:space="default"')}</w:p>`, "\u00a0HH"],
  ["inherited XML preserve", `<w:p xml:space="preserve">${run("\u00a0H", "Arial", "", "")}${run(" H", "Arial", "", "")}</w:p>`, "\u00a0H H"],
  ["split styles", `<w:p>${run("\u00a0", "Arial", '<w:color w:val="FF0000"/>')}${run("\u00a0HH")}</w:p>`, "\u00a0\u00a0HH"],
  ["paragraph boundaries", `<w:p>${run("H")}</w:p><w:p/>` + `<w:p>${run("\u00a0HH")}</w:p>`, "H\u00a0HH"],
  ["line break", `<w:p>${run("\u00a0H")}<w:r><w:br/></w:r>${run("\u00a0H")}</w:p>`, "\u00a0H\u00a0H"],
  ["tab", `<w:p>${run("\u00a0H")}<w:r><w:tab/></w:r>${run("H")}</w:p>`, "\u00a0HH"],
  ["empty cell", "<w:p/>", ""],
  ["XML whitespace only", `<w:p>${run(" \t\r\n", "Arial", "", "")}</w:p>`, ""]
]) it(`preserves cell import boundaries: ${name}`, async () => {
  const input = document(paragraphs!);
  const sync = await convert(input, true), command = await convert(input, false);
  const content = (display: typeof sync) => display.glyphs.slice(0, -"Second body paragraph.".length)
    .filter(g => g.unicode !== "\t");
  assert.equal(content(sync).map(g => g.unicode).join(""), expected);
  assert.deepEqual(content(sync).map(g => [g.unicode, g.matrix.map(value => Math.round(value * 1e6) / 1e6), g.fontName.split("+").at(-1), g.color]),
    content(command).map(g => [g.unicode, g.matrix.map(value => Math.round(value * 1e6) / 1e6), g.fontName.split("+").at(-1), g.color]));
  assert.deepEqual(sync.paths, command.paths);
});
