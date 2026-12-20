import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
// Geometry controls need the same text size with and without a table style.
const paragraph = (text: string) => `<w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const edges = (top?: number, bottom?: number) => `${top === undefined ? "" : `<w:top w:w="${top * 20}" w:type="dxa"/>`}${bottom === undefined ? "" : `<w:bottom w:w="${bottom * 20}" w:type="dxa"/>`}`;
const margins = (top?: number, bottom?: number) => `<w:tblCellMar>${edges(top, bottom)}</w:tblCellMar>`;
function fixture(properties = "", cell = "", styles = "") {
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tblPr>${properties}</w:tblPr><w:tblGrid><w:gridCol w:w="2880"/></w:tblGrid>${["A", "B"].map(text => `<w:tr><w:tc><w:tcPr>${cell}</w:tcPr>${paragraph(text)}${paragraph(text.toLowerCase())}</w:tc></w:tr>`).join("")}</w:tbl>${paragraph("After")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${ns}">${styles}</w:styles>`)
  });
}
async function convert(input: Uint8Array, route: string) {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "AaBbAfter");
    return {glyphs: display.glyphs.map(({unicode, matrix, baselineY}) => ({unicode, matrix, baselineY})), paths: display.paths};
  } finally {await fs.destroy();}
}

for (const route of ["command", "sync"]) {
  it(`defaults omitted vertical margins to zero (${route})`, async () => {
    assert.deepEqual(await convert(fixture(), route), await convert(fixture(margins(0, 0)), route));
  });

  it(`adds only the authored top and bottom margins to text positions and row heights (${route})`, async () => {
    const control = await convert(fixture(margins(0, 0)), route);
    for (const [top, bottom] of [[6, 6], [6, 0], [0, 6]] as const) {
      const display = await convert(fixture(margins(top || undefined, bottom || undefined)), route);
      for (const [index, glyph] of display.glyphs.entries()) {
        const delta = index < 4 ? top + Math.floor(index / 2) * (top + bottom) : 2 * (top + bottom);
        assert.equal(control.glyphs[index]!.baselineY - glyph.baselineY, delta);
        assert.equal(glyph.matrix[4], control.glyphs[index]!.matrix[4]);
      }
      for (const [index, path] of display.paths.entries()) {
        const frame = path.segments[0]!, baseline = control.paths[index]!.segments[0]!;
        assert.equal(frame.kind, "rect");
        assert.equal(baseline.kind, "rect");
        if (frame.kind !== "rect" || baseline.kind !== "rect") throw new Error("Missing table frame");
        assert.equal(frame.height - baseline.height, top + bottom);
      }
    }
  });

  it(`inherits each style margin and preserves direct table and cell overrides (${route})`, async () => {
    const styles = `<w:style w:type="table" w:styleId="Base"><w:tblPr>${margins(6, 9)}</w:tblPr></w:style><w:style w:type="table" w:styleId="Child" w:default="1"><w:basedOn w:val="Base"/><w:tblPr>${margins(3)}</w:tblPr></w:style>`;
    for (const selector of ["", '<w:tblStyle w:val="Child"/>']) {
      assert.deepEqual(await convert(fixture(selector, "", styles), route), await convert(fixture(margins(3, 9)), route));
      assert.deepEqual(await convert(fixture(selector + margins(0), "", styles), route), await convert(fixture(margins(0, 9)), route));
      assert.deepEqual(await convert(fixture(selector + margins(undefined, 6), `<w:tcMar>${edges(0)}</w:tcMar>`, styles), route), await convert(fixture(margins(0, 6)), route));
      assert.deepEqual(await convert(fixture(selector, `<w:tcMar>${edges(undefined, 0)}</w:tcMar>`, styles), route), await convert(fixture(margins(3, 0)), route));
    }
  });
}
