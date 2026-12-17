import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

// Bundled-font contract: a missing combining glyph must use a drawable fallback
// for the whole cluster, retaining source text and each run's paint properties.
for (const route of ["command", "sync"] as const)
for (const family of ["Calibri", "Cambria", "Arial"])
for (const split of [false, true]) test(`combining fallback: ${family}, split=${split} (${route})`, async () => {
  const properties = `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:b/><w:i/>`;
  const run = (text: string, color = "000000") => `<w:r><w:rPr>${properties}<w:color w:val="${color}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const body = split ? run("Cafe") + run("̂", "FF0000") + run(" q") + run("̂", "FF0000") + run(" End") : run("Cafê q̂ End");
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.extractText().trim().normalize("NFC"), "Cafê q̂ End".normalize("NFC"));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.ok(glyphs.filter(g => g.unicode.trim()).every(g => g.outline?.segments.length), "every visible glyph has an outline");
    const marks = glyphs.filter(g => g.unicode === "̂");
    assert.equal(marks.length, split ? 2 : 1);
    for (const mark of marks) {
      const base = glyphs[glyphs.indexOf(mark) - 1]!;
      assert.equal(mark.fontName, base.fontName, "base and mark share shaping context");
      assert.equal(mark.advanceWidth, 0);
      assert.deepEqual(mark.color, {r: split ? 1 : 0, g: 0, b: 0});
    }
    assert.equal(glyphs.at(-1)!.fontName, family === "Calibri" ? "Carlito-BoldItalic" : family === "Cambria" ? "Caladea-BoldItalic" : "LiberationSans-BoldItalic");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), route === "sync" ? ["input.docx"] : ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
