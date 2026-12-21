import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const modes = ["direct-off", "direct-on", "inherited-bold", "paragraph-off", "character-off", "italic-off", "omitted"] as const;
function fixture(style: string, mode: typeof modes[number], font = true) {
  const format = font ? '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:kern w:val="0"/>' : "";
  const paragraphBold = mode === "omitted" ? "" : `<w:b w:val="${mode === "paragraph-off" || mode === "direct-on" ? 0 : 1}"/>`;
  const direct = mode === "direct-on" ? "<w:b/>" : mode === "direct-off" || mode === "italic-off" ? '<w:b w:val="0"/>' : mode === "character-off" ? '<w:rStyle w:val="Regular"/>' : "";
  const paragraph = (id: string, text: string, properties: string) => `<w:p><w:pPr><w:pStyle w:val="${id}"/><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr>${format}${properties}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:style w:type="paragraph" w:styleId="${style}"><w:pPr><w:outlineLvl w:val="${style === "Normal" ? 9 : style === "Heading2" ? 1 : 0}"/></w:pPr><w:rPr>${paragraphBold}</w:rPr></w:style><w:style w:type="character" w:styleId="Regular"><w:name w:val="Regular"/><w:rPr><w:b w:val="0"/></w:rPr></w:style></w:styles>`),
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${paragraph("Normal", "First", '<w:b w:val="0"/>')}${paragraph(style, "Target", direct + (mode === "italic-off" ? "<w:i/>" : ""))}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async") {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let output: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...streams}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...streams
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      output = await readFuseFile(fs, "/input.pdf");
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    } finally {await fs.destroy();}
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList().glyphs;
}

// Recorded LibreOffice WASM 2.7.2: Target at 12pt Arial, regular/bold/italic.
// Compare advances independently of the sync renderer's separate baseline offset.
for (const route of ["command", "sync"] as const) for (const style of ["Heading1", "Heading2", "CustomHeading", "Normal"])
for (const mode of modes) it(`honors resolved DOCX heading weight: ${style} ${mode} (${route})`, async () => {
  const glyphs = await convert(fixture(style, mode), route);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "FirstTarget");
  const target = glyphs.slice(5), bold = mode === "direct-on" || mode === "inherited-bold", italic = mode === "italic-off";
  const positions = bold ? [72.1, 79.42, 86.092, 90.76, 98.08, 104.752] : [72.1, 79.42, 86.092, 90.088, 96.76, 103.432];
  for (const [index, glyph] of target.entries()) {
    assert.equal(glyph.fontName, `LiberationSans${bold ? "-Bold" : italic ? "-Italic" : ""}`);
    assert.equal(glyph.fontSize, 12);
    assert.ok(Math.abs(glyph.matrix[4] - positions[index]!) < 0.002, `${glyph.unicode}: ${glyph.matrix[4]}`);
  }
  assert.ok(target[0]!.baselineY < glyphs[0]!.baselineY, "heading follows the preceding paragraph");
});
for (const route of ["command", "sync"] as const) it(`keeps unformatted heading text regular (${route})`, async () => {
  const glyphs = await convert(fixture("Heading1", "omitted", false), route);
  assert.deepEqual([...new Set(glyphs.slice(5).map(glyph => glyph.fontName))], ["Carlito-Regular"]);
});
for (const route of ["file", "async"] as const) it(`preserves heading weight through ${route}`, async () => {
  const input = fixture("Heading2", "italic-off");
  assert.deepEqual(await convert(input, route), await convert(input, "command"));
});
