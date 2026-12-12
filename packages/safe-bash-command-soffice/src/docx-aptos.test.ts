import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli, runSofficeCliSync } from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file" | "sync") {
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  if (route === "sync") {
    const files = new Map([["/input.docx", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), input);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const sinks = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
    const result = route === "file" ? await runSofficeFileCli(args, { filesystem: fs, ...sinks })
      : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Actual @matbee/libreoffice-converter 2.7.2 WASM PDFs (LibreOffice 24.8.8):
// Aptos substitutes NotoSerif-Regular; this is reference fallback behavior.
for (const route of ["command", "file", "sync"] as const) {
  it(`matches the Aptos reference font and 112.392pt marker width (${route})`, async () => {
    const pdf = await convert(new Uint8Array(readFileSync(new URL("./fixtures/aptos-fallback/docx-font-aptos.docx", import.meta.url))), route);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "Font metric marker");
    assert.ok(glyphs.every(g => g.fontName?.endsWith("NotoSerif-Regular")));
    const width = glyphs.at(-1)!.matrix[4] + glyphs.at(-1)!.advanceWidth - glyphs[0]!.matrix[4];
    assert.ok(Math.abs(width - 112.392) < 0.05, `marker width: ${width}`);
  });
  it(`matches the three-line Aptos reference wrap (${route})`, async () => {
    const pdf = await convert(new Uint8Array(readFileSync(new URL("./fixtures/aptos-fallback/docx-wrap-aptos.docx", import.meta.url))), route);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y).map(g => g.unicode).join("").trim());
    assert.deepEqual(lines, ["Font metric", "marker repeats", "here"]);
  });
  // Existing column tests cover this 80-paragraph input through sync and retained conversion.
  if (route === "command") for (const [fixture, pages, font] of [["../columns-one", 4, "NotoSerif-Regular"], ["columns-existing-arial", 3, "LiberationSans"]] as const)
    it(`preserves theme ${fixture} reference pagination (${route})`, async () => {
      const pdf = await convert(new Uint8Array(readFileSync(new URL(`./fixtures/aptos-fallback/${fixture}.docx`, import.meta.url))), route);
      assert.equal(pdf.pageCount, pages);
      const glyphs = Array.from({ length: pdf.pageCount }, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs).flat();
      assert.equal(glyphs.map(g => g.unicode).join(""), Array.from({ length: 80 }, (_, index) => `P${String(index + 1).padStart(3, "0")}`).join(""));
      assert.ok(glyphs.every(g => g.fontName?.endsWith(font)));
    });
  it(`uses honest styled fallback faces for Aptos Display and preserves Arial and Calibri (${route})`, async () => {
    const cases = [["Aptos Display", "", "NotoSerif-Regular"], ["Aptos", "<w:b/>", "NotoSerif-Bold"],
      ["Aptos", "<w:i/>", "NotoSerif-Italic"], ["Aptos", "<w:b/><w:i/>", "NotoSerif-BoldItalic"],
      ["Arial", "", "LiberationSans"], ["Calibri", "", "Carlito-Regular"]] as const;
    const body = cases.map(([family, properties]) => `<w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>${properties}</w:rPr><w:t>Marker</w:t></w:r></w:p>`).join("");
    const input = createStoredZipArchive({ "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`) });
    const glyphs = (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName?.split("+").at(-1)]), cases.flatMap(([, , font]) => [..."Marker"].map(char => [char, font])));
  });
}
