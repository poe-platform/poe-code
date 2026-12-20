import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";
import { runSofficeFileCli } from "./command.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(body: string, height = 15840) {
  return createStoredZipArchive({
    "word/styles.xml": encode('<w:styles xmlns:w="w"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>'),
    "word/document.xml": encode(`<w:document xmlns:w="w"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="${height}"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`)
  });
}
function paragraph(text: string, font: string, size: number, style = "Normal", bold = false, spacing = "", properties = "") {
  return `<w:p><w:pPr><w:pStyle w:val="${style}"/><w:spacing w:before="0" w:after="0" ${spacing}/>${properties}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="${size * 2}"/><w:b w:val="${bold ? 1 : 0}"/><w:i w:val="0"/><w:color w:val="000000"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
}
async function convert(input: Uint8Array, route: "sync" | "async" | "command" | "file") {
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  if (route === "sync" || route === "async") {
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(files.get("/output/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2.
// Explicit run formatting and zero paragraph spacing isolate the line origin.
for (const route of ["sync", "command"] as const)
for (const style of ["Heading1", "Normal"])
for (const [font, size, first, target, last] of [
  ["Arial", 8, 79.5, 88.7, 97.9], ["Arial", 12, 83.25, 97.05, 110.85], ["Arial", 24, 94.55, 122.15, 149.75],
  ["Times New Roman", 8, 79.5, 88.7, 97.9], ["Times New Roman", 12, 83.2, 97, 110.8], ["Times New Roman", 24, 94.4, 122, 149.6],
  ["Courier New", 8, 78.65, 87.7, 96.75], ["Courier New", 12, 82, 95.6, 109.2], ["Courier New", 24, 92, 119.2, 146.4]
] as const) it(`places ${style} ${font} ${size}pt at its actual line origin (${route})`, async () => {
  const pdf = await convert(document(paragraph("First", font, size) + paragraph("Target", font, size, style, true) + paragraph("Last", font, size)), route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "FirstTargetLast");
  glyphs.forEach((g, index) => {
    const expected = index < 5 ? first : index < 11 ? target : last;
    assert.ok(Math.abs(page.height - g.baselineY - expected) < 0.002, `${g.unicode}: ${page.height - g.baselineY}, expected ${expected}`);
    assert.equal(g.fontSize, size);
    assert.equal(g.fontName.endsWith("-Bold"), index >= 5 && index < 11);
  });
});

for (const route of ["async", "file"] as const) it(`keeps the heading baseline through the ${route} API`, async () => {
  const pdf = await convert(document(paragraph("Target", "Arial", 12, "Heading1", true)), route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "Target");
  assert.ok(glyphs.every(g => Math.abs(page.height - g.baselineY - 83.25) < 0.002));
});

for (const spacing of ["", 'w:line="600" w:lineRule="exact"', 'w:line="600" w:lineRule="atLeast"', 'w:line="360" w:lineRule="auto"'])
it(`keeps heading origins and page flow through wrapping and ${spacing || "natural"} spacing`, async () => {
  const body = (style: string) => paragraph("word ".repeat(30), "Arial", 12, style, true, spacing, '<w:widowControl w:val="0"/>').repeat(5)
    + paragraph("After", "Arial", 8) + paragraph("New page", "Arial", 24, style, true, spacing, '<w:pageBreakBefore/>');
  const heading = await convert(document(body("Heading1"), 4800), "sync");
  const control = await convert(document(body("Normal"), 4800), "sync");
  assert.ok(heading.pageCount > 1);
  assert.equal(heading.pageCount, control.pageCount);
  for (let index = 0; index < heading.pageCount; index++) {
    const positions = (pdf: PdfDocument) => pdf.getPage(index).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontSize, g.matrix[4], g.baselineY]);
    assert.deepEqual(positions(heading), positions(control));
  }
});
