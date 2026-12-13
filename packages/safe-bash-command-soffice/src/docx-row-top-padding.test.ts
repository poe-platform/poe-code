import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const routes = ["command", "file", "async", "sync"] as const;
function document(top: number[], alignment = "top", spacing = 0) {
  const paragraph = (text: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/><w:tblCellSpacing w:w="${spacing * 20}" w:type="dxa"/><w:tblBorders>${["top", "bottom", "left", "right", "insideH", "insideV"].map(edge => `<w:${edge} w:val="nil"/>`).join("")}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[top, [0, 0]].map(margins => `<w:tr><w:trPr><w:trHeight w:val="2000" w:hRule="exact"/></w:trPr>${margins.map((margin, column) => `<w:tc><w:tcPr><w:vAlign w:val="${alignment}"/><w:tcMar><w:top w:w="${margin * 20}"/><w:bottom w:w="0"/></w:tcMar></w:tcPr>${paragraph(column ? "Right" : "Left")}${paragraph("Next")}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`)});
}
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const buffered = route === "sync" || route === "async";
    assert.deepEqual(buffered ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)).sort(), ["/input.docx", "/input.pdf"]);
    return PdfDocument.load(buffered ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded Matbee LibreOffice WASM 2.7.2: first baseline 83.25pt,
// shifted by max(left, right), with the second row unchanged.
for (const route of routes) it(`shares the collapsed row's maximum top margin (${route})`, async () => {
  const control = await convert(document([0, 0]), route);
  for (const margins of [[0, 0], [18, 0], [0, 18], [6, 18], [36, 18], [18, 18]]) {
    const actual = await convert(document(margins), route);
    assert.equal(actual.glyphs.map(g => g.unicode).join(""), "LeftNextRightNextLeftNextRightNext");
    for (const [index, glyph] of actual.glyphs.entries()) {
      const original = control.glyphs[index]!;
      assert.equal(glyph.matrix[4], original.matrix[4]);
      assert.equal(glyph.fontName, original.fontName);
      assert.equal(glyph.fontSize, 12);
      assert.deepEqual(glyph.color, original.color);
      assert.ok(Math.abs(original.baselineY - glyph.baselineY - (index < 17 ? Math.max(...margins) : 0)) < 0.002, `${margins}: glyph ${index} baseline ${792 - glyph.baselineY}`);
    }
    assert.ok(Math.abs(792 - actual.glyphs[0]!.baselineY - 83.25 - Math.max(...margins)) < 0.002);
  }
});
for (const route of ["command", "sync"] as const) {
  it(`keeps center and bottom alignment within shared padding (${route})`, async () => {
    for (const alignment of ["center", "bottom"]) {
      assert.deepEqual((await convert(document([6, 18], alignment), route)).glyphs.map(g => g.baselineY), (await convert(document([18, 18], alignment), route)).glyphs.map(g => g.baselineY));
    }
  });
  it(`keeps separated cells' margins independent (${route})`, async () => {
    const control = await convert(document([0, 0], "top", 5), route);
    const actual = await convert(document([18, 0], "top", 5), route);
    for (const [index, glyph] of actual.glyphs.entries())
      assert.ok(Math.abs(control.glyphs[index]!.baselineY - glyph.baselineY - (index < 8 ? 18 : 0)) < 0.002);
  });
}

for (const failure of ["input limit", "output limit", "cancel publication"] as const) it(`cleans up shared-padding conversion on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = document([6, 18], "center"), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    await assert.rejects(async () => createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}}, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const run of [runSofficeCli, runSofficeCliSync]) it(`preserves authored unequal margins in DOCX round trips (${run.name})`, async () => {
  const input = document([6, 18]), files = new Map([["/input.docx", input]]);
  const result = await run(["--convert-to", "docx", "--outdir", "/output", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(readZipArchiveEntries(files.get("/output/input.docx")!).get("word/document.xml"), readZipArchiveEntries(input).get("word/document.xml"));
});
