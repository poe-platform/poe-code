import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const run = (text: string, properties = "", preserve = false) => `<w:r><w:rPr>${properties}</w:rPr><w:t${preserve ? ' xml:space="preserve"' : ""}>${text}</w:t></w:r>`;
for (const mode of ["ordinary", "preserve", "split"] as const) {
  it(`retains internal spaces and their styled advances (${mode})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const middle = mode === "split"
      ? run("B ", "", true) + run(" C", '<w:b/><w:sz w:val="40"/><w:color w:val="FF0000"/>', true)
      : run("B  C", "", mode === "preserve");
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run("A")}${middle}${run("D")}</w:p></w:body></w:document>`)});
    try {
      await writeFuseFile(fs, "/input.docx", input);
      for (const format of ["txt", "pdf"]) {
        const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(["--headless", "--convert-to", format, "/input.docx"]), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); }}});
        assert.equal(result.exitCode, 0);
        const output = await readFuseFile(fs, `/input.${format}`);
        if (format === "txt") assert.equal(new TextDecoder("utf-8", {ignoreBOM: true}).decode(output), "\ufeffAB  CD\n");
        else {
          const pdf = PdfDocument.load(output);
          const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
          assert.equal(glyphs.map(g => g.unicode).join(""), "AB  CD");
          for (let i = 1; i < glyphs.length; i++)
            assert.ok(Math.abs(glyphs[i]!.matrix[4] - glyphs[i - 1]!.matrix[4] - glyphs[i - 1]!.advanceWidth) < 0.002);
          if (mode === "split") {
            assert.equal(glyphs[2]!.fontSize, 11);
            assert.equal(glyphs[3]!.fontSize, 20);
            assert.equal(glyphs[3]!.color.r, 1);
            assert.equal(glyphs[3]!.color.g, 0);
          }
        }
      }
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    } finally { await fs.destroy(); }
  });
}

for (const alignment of ["left", "both"]) it(`wraps full gaps and justifies each gap once (${alignment})`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:jc w:val="${alignment}"/></w:pPr>${run("A ", "", true)}${run(" B C  D E  F G  H I  J", '<w:color w:val="FF0000"/>', true)}</w:p><w:sectPr><w:pgSz w:w="4080"/><w:pgMar w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`)});
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); }}});
    assert.equal(result.exitCode, 0);
    const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
    const baselines = [...new Set(glyphs.map(g => g.baselineY))];
    assert.ok(baselines.length > 1);
    const lines = baselines.map(y => glyphs.filter(g => g.baselineY === y));
    assert.deepEqual(lines.map(line => line.map(g => g.unicode).join("")), ["A  B C  D E", "F G  H I  J"]);
    for (const [index, line] of lines.entries()) {
      const last = line.at(-1)!;
      const right = last.matrix[4] + last.advanceWidth;
      assert.ok(right <= 132.003);
      const expanded = alignment === "both" && index < lines.length - 1;
      // @matbee/libreoffice-converter 2.7.2 also undershoots 132 (131.682 with its different default
      // font/line fit). Preserve our line fit: single spaces split the 18-twip
      // expansion into two 0.44pt PDF advances; multi-space gaps expand once.
      if (expanded) assert.ok(Math.abs(right - 131.8815) < 0.003, `right edge ${right}`);
      const expansion = [0, 0, 0.93925, 0.44, 0.44, 0, 0, 0.93925, 0.44, 0.44];
      for (let i = 1; i < line.length; i++) {
        const extra = line[i]!.matrix[4] - line[i - 1]!.matrix[4] - line[i - 1]!.advanceWidth;
        assert.ok(Math.abs(extra - (expanded ? expansion[i - 1]! : 0)) < 0.003, `glyph ${i}: expansion ${extra}`);
      }
    }
  } finally { await fs.destroy(); }
});
