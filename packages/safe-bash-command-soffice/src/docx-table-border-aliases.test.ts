import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route, valid = true) {
  const original = input.slice(), previous = new TextEncoder().encode("existing PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, valid ? 0 : 1, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual([...files.keys()], ["/input.docx", "/input.pdf"]);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (!valid) {assert.deepEqual(output, previous); return undefined;}
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
const fixture = async (size: number, edge: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-table-border-aliases/table-border-alias-next-${size}-${edge}.docx`, import.meta.url)));

// Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2):
// logical/physical pairs have identical paths and glyphs at both widths in LTR.
// Compare our complete display lists to preserve existing row segmentation.
for (const route of ["command", "sync"] as const)
for (const size of [4, 16])
for (const [physical, logical, colors] of [
  ["left", "start", [[0, 102, 153]]],
  ["right", "end", [[204, 51, 0]]],
  ["both", "bothAliases", [[0, 102, 153], [204, 51, 0]]]
] as const)
it(`paints ${logical} like ${physical} at ${size / 8}pt (${route})`, async () => {
  const expected = (await convert(await fixture(size, physical), route))!;
  const actual = (await convert(await fixture(size, logical), route))!;
  assert.equal(expected.glyphs.map(glyph => glyph.unicode).join(""), "Ab12ControlNext Ab12Next Control");
  for (const glyph of expected.glyphs) {
    assert.equal(glyph.fontName, "LiberationSans");
    assert.equal(glyph.fontSize, 12);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
  const strokes = expected.paths.filter(path => path.strokeColor);
  assert.equal(strokes.length, colors.length * 2);
  for (const color of colors) assert.equal(strokes.filter(path => {
    assert.equal(path.strokeWidth, size / 8);
    return JSON.stringify([path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(c => Math.round(c * 255))) === JSON.stringify(color);
  }).length, 2);
  assert.deepEqual(actual, expected);
});

function document(table: string, cell = "", style = "") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document ${ns}><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Base"/><w:tblBorders>${table}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[0, 1].map(row => `<w:tr>${[0, 1].map(column => `<w:tc><w:tcPr><w:tcBorders>${column === 0 ? cell : ""}</w:tcBorders><w:shd w:fill="DDEEFF"/></w:tcPr><w:p><w:r><w:t>Cell ${row} ${column}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl><w:p><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles ${ns}><w:style w:type="table" w:styleId="Base"><w:tblPr><w:tblBorders>${style}</w:tblBorders></w:tblPr></w:style></w:styles>`)
  });
}
const border = (edge: string, val = "single", color = "006699") => `<w:${edge} w:val="${val}" w:sz="16" w:color="${color}"/>`;
for (const route of ["command", "sync"] as const) {
  for (const [name, logical, physical, cell, style] of [
    ["nil", border("start", "nil"), border("left", "nil"), "", border("left")],
    ["none", border("end", "none"), border("right", "none"), "", border("right")],
    ["direct override", border("start"), border("left"), "", border("left", "single", "CC3300")],
    ["cell override", border("start"), border("left"), border("left", "single", "CC3300"), ""],
    ["cell clear", border("start"), border("left"), border("left", "nil"), ""],
    ["alias first", border("start") + border("left", "nil") + border("end") + border("right", "nil"), border("left") + border("right"), "", ""],
    ["alias last", border("left", "nil") + border("start") + border("right", "nil") + border("end"), border("left") + border("right"), "", ""]
  ] as const) it(`preserves ${name}, adjacent cells and formatting (${route})`, async () => {
    assert.deepEqual(await convert(document(logical, cell, style), route), await convert(document(physical, cell, style), route));
  });
}
for (const route of ["file", "async"] as const)
it(`exposes logical table border paint through ${route}`, async () => {
  assert.deepEqual(await convert(await fixture(16, "bothAliases"), route), await convert(await fixture(16, "both"), route));
});
for (const route of ["command", "file", "async", "sync"] as const)
it(`rejects malformed logical borders without replacing output (${route})`, async () => {
  await convert(document(border("end", "wave")), route, false);
});
