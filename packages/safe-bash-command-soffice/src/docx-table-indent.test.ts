import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
// Geometry controls need the same text size with and without a table style.
const paragraph = (text: string) => `<w:p><w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const indentation = (twips: number) => `<w:tblInd w:w="${twips}" w:type="dxa"/>`;
function fixture(properties: string, styles = "", rows = 1, margin = 1800) {
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body>${paragraph("Before")}<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/>${properties}</w:tblPr><w:tblGrid><w:gridCol w:w="1440"/><w:gridCol w:w="1440"/></w:tblGrid>${Array.from({length: rows}, (_, row) => `<w:tr><w:trPr><w:trHeight w:val="440" w:hRule="atLeast"/>${row === 0 ? "<w:tblHeader/>" : ""}</w:trPr><w:tc><w:tcPr><w:shd w:fill="FF0000"/></w:tcPr>${paragraph(rows > 1 ? `LEFT${row} words wrap inside this narrow cell` : "LEFT")}</w:tc><w:tc>${paragraph(`RIGHT${row}`)}</w:tc></w:tr>`).join('')}</w:tbl>${paragraph("After")}<w:sectPr><w:pgSz w:w="12240" w:h="7200"/><w:pgMar w:left="${margin}" w:right="1440" w:top="720" w:bottom="720"/></w:sectPr></w:body></w:document>`),
    ...(styles ? {"word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${ns}">${styles}</w:styles>`)} : {})
  });
}
async function convert(input: Uint8Array, route: string) {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"], files = new Map([["/input.docx", input]]);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    return Array.from({length: pdf.getPageCount()}, (_, page) => pdf.getPage(page).evaluateDisplayList());
  } finally {await fs.destroy();}
}
function shifted(actual: Awaited<ReturnType<typeof convert>>, control: Awaited<ReturnType<typeof convert>>, delta: number, before = "Before", after = "After") {
  assert.equal(actual.length, control.length);
  for (const [index, page] of actual.entries()) {
    const baseline = control[index]!, text = baseline.glyphs.map(g => g.unicode).join("");
    assert.equal(page.glyphs.map(g => g.unicode).join(""), text);
    for (const [i, glyph] of page.glyphs.entries()) {
      const outside = (text.startsWith(before) && i < before.length) || (after && text.endsWith(after) && i >= text.length - after.length);
      const expected = [...baseline.glyphs[i]!.matrix];
      expected[4] = expected[4]! + (outside ? 0 : delta);
      for (const [coordinate, value] of glyph.matrix.entries()) assert.ok(Math.abs(value - expected[coordinate]!) < 0.002, `page ${index}, glyph ${i}, coordinate ${coordinate}: ${value} != ${expected[coordinate]}`);
    }
    const shiftedPaths = page.paths.map(path => ({...path, segments: path.segments.map(segment => "x" in segment ? {...segment, x: segment.x - delta} : segment)}));
    // Decimal table origins introduce floating-point noise in PDF rectangle widths.
    const rounded = (_key: string, value: unknown) => typeof value === "number" ? Math.round(value * 1e6) / 1e6 : value;
    assert.equal(JSON.stringify(shiftedPaths, rounded), JSON.stringify(baseline.paths, rounded));
  }
}
for (const route of ["command", "sync"]) {
  it(`shifts both attached table cells by 72pt without moving the preceding paragraph (${route})`, async () => {
    const left = await convert(new Uint8Array(await readFile(new URL("./fixtures/table-position-left.docx", import.meta.url))), route);
    const indent = await convert(new Uint8Array(await readFile(new URL("./fixtures/table-position-indent.docx", import.meta.url))), route);
    shifted(indent, left, 72, "Table position", "");
  });
  it(`preserves signed indentation, wrapping, repeated headers, pagination and section margins (${route})`, async () => {
    for (const rows of [1, 16]) for (const margin of [1080, 1800]) {
      const control = await convert(fixture("", "", rows, margin), route);
      if (rows > 1) assert.ok(control.length > 1);
      for (const twips of [0, 1440, -720]) shifted(await convert(fixture(indentation(twips), "", rows, margin), route), control, twips / 20);
    }
  });
  it(`ignores indentation for automatic widths and non-left alignment (${route})`, async () => {
    const control = await convert(fixture(""), route);
    for (const type of ["auto", "pct", "nil"]) shifted(await convert(fixture(`<w:tblInd w:w="1440" w:type="${type}"/>`), route), control, 0);
    for (const alignment of ["center", "right", "end"]) {
      const justification = `<w:jc w:val="${alignment}"/>`;
      shifted(await convert(fixture(indentation(1440) + justification), route), await convert(fixture(justification), route), 0);
    }
  });
  it(`resolves inherited and default table indentation with direct zero and negative overrides (${route})`, async () => {
    const styles = `<w:style w:type="table" w:styleId="Base"><w:tblPr>${indentation(1440)}</w:tblPr></w:style><w:style w:type="table" w:styleId="Child" w:default="1"><w:basedOn w:val="Base"/></w:style>`;
    const control = await convert(fixture(""), route);
    for (const selector of ["", '<w:tblStyle w:val="Child"/>']) {
      shifted(await convert(fixture(selector, styles), route), control, 72);
      for (const twips of [0, -720]) shifted(await convert(fixture(selector + indentation(twips), styles), route), control, twips / 20);
    }
  });
}
