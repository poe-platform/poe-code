import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import spans from "./fixtures/docx-empty-margin-width/spans.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
type Edge = "left" | "right" | "top" | "bottom";
type Placement = "direct" | "table" | "style" | "firstRow";
type Variant = "plain" | "emptytyped" | "emptybare" | "zero" | "positive";
function fixture(edge: Edge, placement: Placement, variant: Variant, direct = "") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const margin = variant === "plain" ? "" : `<w:${edge}${variant === "emptybare" ? "" : ` w:type="dxa"${variant === "emptytyped" ? "" : ` w:w="${variant === "zero" ? 0 : 360}"`}`}/>`;
  const padding = (value: string) => `<w:tcPr><w:tcMar>${value}</w:tcMar></w:tcPr>`;
  const inherited = `<w:${edge} w:w="360" w:type="dxa"/>`;
  const borders = ["top", "bottom", "left", "right", "insideH", "insideV"].map(side => `<w:${side} w:val="nil"/>`).join("");
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document ${ns}><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblW w:w="2400" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblBorders>${borders}</w:tblBorders><w:tblLook w:val="${placement === "firstRow" ? "0620" : "0600"}"/>${placement === "table" ? `<w:tblCellMar>${margin}</w:tblCellMar>` : ""}</w:tblPr><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>${[0, 1].map(row => `<w:tr><w:trPr><w:trHeight w:val="2000" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/><w:vAlign w:val="${edge === "bottom" ? "bottom" : "top"}"/><w:tcMar>${row === 0 ? direct || (placement === "direct" ? margin : "") : ""}</w:tcMar></w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="left"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Alpha beta gamma delta epsilon zeta</w:t></w:r></w:p></w:tc></w:tr>`).join("")}</w:tbl><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles ${ns}><w:style w:type="table" w:styleId="Base">${placement === "table" ? `<w:tblPr><w:tblCellMar>${inherited}</w:tblCellMar></w:tblPr>` : padding(inherited)}</w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${placement === "style" ? padding(margin) : placement === "firstRow" ? `<w:tblStylePr w:type="firstRow">${padding(margin)}</w:tblStylePr>` : ""}</w:style></w:styles>`)
  });
}
async function convert(input: Uint8Array, route: Route) {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
// Recorded LibreOffice WASM 24.8.8.0 (@matbee/libreoffice-converter 2.7.2).
// Each case has a second row without a direct override to catch leaked resets.
for (const route of ["command", "sync"] as const)
for (const edge of ["left", "right", "top", "bottom"] as const)
for (const placement of ["direct", "table", "style", "firstRow"] as const)
it(`defaults present ${edge} margins to zero in ${placement} (${route})`, async () => {
  const pages = new Map<Variant, Awaited<ReturnType<typeof convert>>>();
  for (const variant of ["plain", "emptytyped", "emptybare", "zero", "positive"] as const) {
    const page = await convert(fixture(edge, placement, variant), route);
    const expected = spans[`${edge}-${placement}-${variant}`];
    assert.equal(page.glyphs.map(g => g.unicode).join(""), expected.map(s => s[0]).join(""), variant);
    let index = 0;
    for (const [text, x, y] of expected) {
      assert.ok(Math.abs(page.glyphs[index]!.matrix[4] - Number(x)) < 0.15, `${variant}: x`);
      for (const ignored of String(text)) {
        const glyph = page.glyphs[index++]!;
        assert.ok(Math.abs(792 - glyph.baselineY - Number(y)) < 0.15, `${variant}: y`);
        assert.equal(glyph.fontSize, 12);
        assert.equal(glyph.fontName, "LiberationSans");
      }
    }
    pages.set(variant, page);
  }
  assert.deepEqual(pages.get("emptytyped"), pages.get("zero"));
  assert.deepEqual(pages.get("emptybare"), pages.get("zero"));
  assert.deepEqual(pages.get("plain"), pages.get("positive"));
});
for (const route of ["file", "async"] as const)
it(`defaults omitted margin width through the ${route} entry point`, async () => {
  assert.deepEqual(await convert(fixture("top", "direct", "emptytyped"), route), await convert(fixture("top", "direct", "zero"), route));
});
for (const route of ["command", "sync"] as const)
it(`keeps direct margins above conditional and basedOn resets (${route})`, async () => {
  const plain = await convert(fixture("top", "direct", "plain"), route);
  assert.deepEqual(await convert(fixture("top", "firstRow", "emptybare", '<w:top w:w="360"/>'), route), plain);
  const zero = await convert(fixture("top", "direct", "zero"), route);
  assert.deepEqual(await convert(fixture("top", "firstRow", "positive", '<w:top/>'), route), zero);
});
