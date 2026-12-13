import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, createQuotaFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr>${text}</w:r>`;
const paragraph = (text: string, properties = '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>') => `<w:p><w:pPr>${properties}</w:pPr>${run(text)}</w:p>`;
function document(direction: string, {neighbor = "lrTb", border = 0, content = paragraph("<w:t>A1</w:t>"), inherited = ""} = {}) {
  const cell = (direction: string, content: string) => `<w:tc><w:tcPr>${direction ? `<w:textDirection w:val="${direction}"/>` : ""}<w:tcMar>${["top", "bottom", "left", "right"].map(edge => `<w:${edge} w:w="100" w:type="dxa"/>`).join("")}</w:tcMar></w:tcPr>${content}</w:tc>`;
  const row = (cells: string) => `<w:tr><w:trPr><w:trHeight w:val="1800" w:hRule="exact"/></w:trPr>${cells}</w:tr>`;
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Direction"/><w:tblLayout w:type="fixed"/><w:tblBorders>${["top", "bottom", "left", "right", "insideH", "insideV"].map(edge => `<w:${edge} w:val="${border ? "single" : "nil"}" w:sz="${border * 8}" w:color="000000"/>`).join("")}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${row(cell(direction, content) + cell(neighbor, paragraph("<w:t>B1</w:t>")))}${row(cell("lrTb", paragraph("<w:t>A2</w:t>")) + cell("lrTb", paragraph("<w:t>B2</w:t>")))}</w:tbl><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${ns}"><w:style w:type="table" w:styleId="Direction">${inherited ? `<w:tcPr><w:textDirection w:val="${inherited}"/></w:tcPr>` : ""}</w:style></w:styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync") {
  const original = input.slice(), backing = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  const files = new Map([["/input.docx", input], ["/input.pdf", Uint8Array.of(1, 2, 3)]]);
  const args = ["--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy(); await backing.destroy();}
}

for (const route of ["command", "sync"] as const) {
  for (const neighbor of ["lrTb", "tbRl"]) for (const border of [0, 0.5])
  it(`keeps lrTbV on the horizontal paragraph path (${route}, ${neighbor}, ${border}pt)`, async () => {
    const control = await convert(document("", {neighbor, border}), route);
    for (const direction of ["lrTb", "lrTbV"]) {
      const actual = await convert(document(direction, {neighbor, border}), route);
      assert.equal(actual.glyphs.map(g => g.unicode).join(""), "A1B1A2B2");
      // Recorded @matbee/libreoffice-converter 2.7.2 WASM baselines, from page top.
      assert.equal(792 - actual.glyphs[0]!.matrix[5], 88.25 + border);
      assert.equal(792 - actual.glyphs[4]!.matrix[5], 178.25 + border);
      for (const glyph of actual.glyphs) {
        assert.equal(glyph.fontName, "LiberationSans");
        assert.equal(glyph.fontSize, 12);
      }
      assert.deepEqual(actual, control, "text, geometry, directions, borders and unaffected cells");
    }
  });

  it(`preserves paragraph spacing, indents and multiline layout on inherited resets (${route})`, async () => {
    const content = paragraph("<w:t>Alpha</w:t><w:br/><w:t>Beta</w:t>", '<w:spacing w:before="80" w:after="100" w:line="300" w:lineRule="auto"/><w:ind w:left="140" w:right="120" w:firstLine="60"/>')
      + paragraph("<w:t>Gamma delta epsilon zeta</w:t>", '<w:spacing w:before="60" w:after="0"/><w:ind w:left="160" w:hanging="40"/>');
    const control = await convert(document("lrTb", {content}), route);
    assert.ok(new Set(control.glyphs.slice(0, -6).map(g => g.matrix[5])).size >= 4, "explicit and wrapped lines");
    for (const inherited of ["", "tbRl", "tbRlV", "btLr"]) for (const direction of ["lrTb", "lrTbV"]) {
      assert.deepEqual(await convert(document(direction, {content, inherited}), route), control);
    }
  });
}
for (const route of ["file", "async"] as const) it(`uses horizontal lrTbV layout through ${route}`, async () => {
  const actual = await convert(document("lrTbV", {inherited: "tbRl"}), route);
  assert.equal(792 - actual.glyphs[0]!.matrix[5], 88.25);
  assert.deepEqual(actual, await convert(document("lrTb"), route));
});
