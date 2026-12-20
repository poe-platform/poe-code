import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(size: number, after?: number, style = "Normal") {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const body = ["First", "Second", "Third"].map(text => `<w:p><w:pPr><w:pStyle w:val="${style}"/>${after === undefined ? "" : `<w:spacing w:before="0" w:after="${after}"/>`}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${size * 2}"/><w:b w:val="0"/><w:i w:val="0"/><w:color w:val="000000"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${namespace}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${size * 2}"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Normal" w:default="1"/><w:style w:type="paragraph" w:styleId="CustomBody"/><w:style w:type="paragraph" w:styleId="Heading1"><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>`)
  });
}

async function convert(input: Uint8Array, route: "sync" | "async" | "file" | "command") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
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
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "sync" || route === "async" ? ["input.docx"] : ["input.docx", "input.pdf"]);
    return output;
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 2.7.2 baselines for three ordinary Arial paragraphs.
for (const route of ["sync", "command"] as const) for (const [size, first, advance] of [[8, 79.5, 9.2], [12, 83.25, 13.8], [18, 88.9, 20.7]] as const)
for (const after of [undefined, 0, 120]) it(`resolves omitted DOCX after-spacing without cumulative drift (${route}, ${size}pt, ${after})`, async () => {
  const pdf = PdfDocument.load(await convert(document(size, after), route));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "FirstSecondThird");
  assert.ok(glyphs.every(glyph => glyph.fontName === "LiberationSans" && glyph.fontSize === size));
  const lines = [glyphs[0]!, glyphs[5]!, glyphs[11]!];
  for (const [index, glyph] of lines.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - 72.1) < 0.001);
    assert.ok(Math.abs(792 - glyph.baselineY - (first + index * (advance + (after ?? 0) / 20))) < 0.001, `baseline ${index}: ${792 - glyph.baselineY}`);
  }
});

for (const route of ["sync", "command", "async", "file"] as const)
it(`treats omitted CustomBody spacing as explicit zero (${route})`, async () => {
  assert.deepEqual(await convert(document(12, undefined, "CustomBody"), route), await convert(document(12, 0, "CustomBody"), route));
});

for (const route of ["sync", "command"] as const)
it(`preserves the separate heading spacing default (${route})`, async () => {
  assert.deepEqual(await convert(document(12, undefined, "Heading1"), route), await convert(document(12, 80, "Heading1"), route));
});
