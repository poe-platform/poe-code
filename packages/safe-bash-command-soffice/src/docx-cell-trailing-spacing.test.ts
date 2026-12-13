import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createQuotaFuseFileSystem} from "@poe-code/safe-fs/fs/quota";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

// Recorded LibreOffice WASM 2.7.2 results: one twip changes whether the final
// paragraph has a print area. Positive areas still paint partially clipped ink.
const cases = [
  [60, 24, 12, 5, 0, true], [60, 24, 12.15, 5, 0, true],
  [60, 24, 12.2, 5, 0, false], [60, 24, 12.25, 5, 0, false],
  [60, 24, 12.3, 5, 0, false], [60, 24, 13, 5, 0, false],
  [60, 24, 18, 5, 0, false], [71.75, 24, 24, 5, 0, false],
  [71.8, 24, 24, 5, 0, false], [71.85, 24, 24, 5, 0, true],
  [72, 24, 24, 5, 0, true], [60, 24, 24, 0, 0, false],
  [60, 12, 24, 5, 24, true], [60, 24, 0, 5, 24, true],
  [90, 24, 24, 5, 24, true], [60, 24, 24, 5, 0, false],
  [60, 24, 24, 5, 24, false]
] as const;

function document(height: number, first: number, last: number, margin: number, normal: number, rule = "exact", wrap = false) {
  const paragraph = (text: string, after: number) => `<w:p><w:pPr><w:spacing w:before="0" w:after="${Math.round(after * 20)}" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const rows = [1, 2].map(row => `<w:tr><w:trPr><w:trHeight w:val="${Math.round(height * 20)}" w:hRule="${rule}"/></w:trPr>${[1, 2].map(column => `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/><w:tcMar><w:top w:w="${margin * 20}" w:type="dxa"/><w:bottom w:w="${margin * 20}" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tcMar></w:tcPr>${paragraph(`R${row}C${column}`, first)}${paragraph(`Next R${row}C${column}${wrap ? " more text to wrap onto another line" : ""}`, last)}</w:tc>`).join("")}</w:tr>`).join("");
  const encode = (text: string) => new TextEncoder().encode(text);
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblW w:w="4800" w:type="dxa"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(edge => `<w:${edge} w:val="nil"/>`).join("")}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${rows}</w:tbl>${paragraph("After table", 0)}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="${normal * 20}"/></w:pPr><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:style></w:styles>`)
  });
}

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const backing = createMemoryFuseFileSystem(), fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    if (route === "command" || route === "file") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy(); await backing.destroy();}
}

for (const route of ["command", "file", "async", "sync"] as const)
for (const [height, first, last, margin, normal, visible] of cases) {
  if ((route === "file" || route === "async") && !(height === 60 && (last === 12.15 || last === 12.2))) continue;
  it(`honors final cell print area: ${height}/${first}/${last}/${margin}/${normal} (${route})`, async () => {
    const pdf = await convert(document(height, first, last, margin, normal), route);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), {glyphs} = page.evaluateDisplayList();
    assert.equal(glyphs.map(g => g.unicode).join(""), [1, 2].flatMap(row => [1, 2].map(column => `R${row}C${column}${visible ? `Next R${row}C${column}` : ""}`)).join("") + "After table");
    for (let cell = 0; cell < 4; cell++) {
      const glyph = glyphs[cell * (visible ? 13 : 4)]!;
      assert.ok(Math.abs(glyph.matrix[4] - (95 + cell % 2 * 120)) < 0.15);
      assert.ok(Math.abs(792 - glyph.baselineY - (83.25 + margin + Math.floor(cell / 2) * height)) < 0.051, "preserve first paragraph and row baseline");
      if (visible) assert.ok(Math.abs(glyph.baselineY - glyphs[cell * 13 + 4]!.baselineY - (13.8 + first)) < 0.001, "preserve final paragraph baseline");
    }
    assert.ok(Math.abs(792 - glyphs.at(-11)!.baselineY - (83.25 + height * 2)) < 0.051, "following paragraph stays below the same row boxes");
    const bitmap = page.renderToBitmap({scale: 4, cropRect: {x: 94 * 4, y: 110 * 4, width: 76 * 4, height: 17 * 4}});
    let ink = 0;
    for (let offset = 0; offset < bitmap.data.length; offset += 4) if (bitmap.data[offset]! < 128 && bitmap.data[offset + 1]! < 128 && bitmap.data[offset + 2]! < 128) ink++;
    if (visible) assert.ok(ink > 1000, `retain partially clipped visible ink: ${ink}`);
    else assert.equal(ink, 0, "empty paragraph print area paints no ink");
  });
}

for (const route of ["command", "sync"] as const) {
  it(`keeps automatic row sizing with trailing spacing (${route})`, async () => {
    const pdf = await convert(document(60, 24, 24, 5, 0, "atLeast"), route);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "R1C1Next R1C1R1C2Next R1C2R2C1Next R2C1R2C2Next R2C2After table");
    assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[26]!.baselineY - 85.6) < 0.001);
  });
  it(`omits every wrapped line of an empty final print area (${route})`, async () => {
    const pdf = await convert(document(60, 24, 12.2, 5, 0, "exact", true), route);
    assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "R1C1R1C2R2C1R2C2After table");
  });
}
