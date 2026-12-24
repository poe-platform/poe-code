import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeCli } from "./index.js";

const run = (text: string, properties = "", preserve = false) => `<w:r><w:rPr>${properties}</w:rPr><w:t${preserve ? ' xml:space="preserve"' : ""}>${text}</w:t></w:r>`;
for (const buffered of [false, true]) for (const mode of ["ordinary", "preserve", "split"] as const) {
  it(`retains internal spaces and their styled advances (${mode}, sync=${buffered})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const middle = mode === "split"
      ? run("B ", "", true) + run(" C", '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:b/><w:sz w:val="40"/><w:color w:val="FF0000"/>', true)
      : run("B  C", "", mode === "preserve");
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run("A")}${middle}${run("D")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1080" w:right="1080" w:top="1440" w:bottom="1080"/></w:sectPr></w:body></w:document>`)});
    try {
      await writeFuseFile(fs, "/input.docx", input);
      for (const format of ["txt", "pdf"]) {
        const files = new Map([["/input.docx", input]]);
        const result = buffered ? runSofficeCliSync(["--convert-to", format, "/input.docx"], files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(["--headless", "--convert-to", format, "/input.docx"]), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); }}});
        assert.equal(result.exitCode, 0);
        const output = buffered ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
        if (format === "txt") assert.equal(new TextDecoder("utf-8", {ignoreBOM: true}).decode(output), "\ufeffAB  CD\n");
        else {
          const pdf = PdfDocument.load(output);
          const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
          assert.equal(glyphs.map(g => g.unicode).join(""), "AB  CD");
          // Native LibreOffice WASM 2.7.2, default Calibri 11 and the authored Arial 20 span.
          const origins = mode === "split" ? [54.1, 60.458, 66.431, 68.95, 74.49, 88.95] : [54.1, 60.458, 66.431, 68.917, 71.403, 77.266];
          for (const [i, glyph] of glyphs.entries()) assert.ok(Math.abs(glyph.matrix[4] - origins[i]!) < (mode === "split" ? 0.051 : 0.002));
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

for (const buffered of [false, true]) for (const alignment of ["left", "both"]) it(`wraps full gaps and justifies each gap once (${alignment}, sync=${buffered})`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:jc w:val="${alignment}"/></w:pPr>${run("A ", "", true)}${run(" B C  D E  F G  H I  J", '<w:color w:val="FF0000"/>', true)}</w:p><w:sectPr><w:pgSz w:w="4080"/><w:pgMar w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`)});
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const files = new Map([["/input.docx", input]]);
    const result = buffered ? runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); }}});
    assert.equal(result.exitCode, 0);
    const glyphs = PdfDocument.load(buffered ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
    const baselines = [...new Set(glyphs.map(g => g.baselineY))];
    assert.ok(baselines.length > 1);
    const lines = baselines.map(y => glyphs.filter(g => g.baselineY === y));
    assert.deepEqual(lines.map(line => line.map(g => g.unicode).join("")), [alignment === "left" ? "A  B C  D E  F " : "A  B C  D E  F", "G  H I  J"]);
    // Recorded native glyph origins preserve full gaps and their justification.
    const origins = alignment === "left" ? [[72.1, 78.458, 80.95, 83.436, 89.409, 91.895, 97.758, 100.244, 102.73, 109.495, 111.981, 117.349, 119.835, 122.321, 127.37], [72.1, 79.03, 81.516, 84.002, 90.855, 93.341, 96.102, 98.588, 101.074]] : [[72.1, 79.008, 81.5, 84.525, 90.751, 93.534, 99.639, 102.664, 105.447, 112.454, 115.226, 120.836, 123.861, 126.633], [72.1, 79.03, 81.516, 84.002, 90.855, 93.341, 96.102, 98.588, 101.074]];
    for (const [index, line] of lines.entries()) for (const [i, glyph] of line.entries())
      assert.ok(Math.abs(glyph.matrix[4] - origins[index]![i]!) < (buffered ? 0.002 : 0.051), `line ${index}, glyph ${i}: ${glyph.matrix[4]}`);
  } finally { await fs.destroy(); }
});

for (const count of [1, 2, 3, 5]) for (const space of ["default", "preserve"]) {
  it(`keeps ${count} internal Arial spaces with xml:space=${space} in both buffered APIs`, async () => {
    const text = `AB${" ".repeat(count)}CD`;
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:color w:val="FF0000"/></w:rPr><w:t xml:space="${space}">${text}</w:t></w:r></w:p></w:body></w:document>`)});
    const original = input.slice();
    for (const convert of [runSofficeCliSync, runSofficeCli]) {
      const files = new Map([["/input.docx", input], ["/unrelated.pdf", new Uint8Array([1, 2, 3])]]);
      const result = await convert(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      const pdf = PdfDocument.load(files.get("/output/input.pdf")!);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), text);
      // Recorded @matbee/libreoffice-converter 2.7.2 Arial 12 advances,
      // allowing the existing font-unit rounding difference.
      const c = glyphs[count + 2]!;
      assert.ok(Math.abs(c.matrix[4] - glyphs[0]!.matrix[4] - (16.008 + count * 3.324)) < 0.09);
      assert.deepEqual(input, original);
      assert.deepEqual(files.get("/input.docx"), original);
      assert.deepEqual(files.get("/unrelated.pdf"), new Uint8Array([1, 2, 3]));
    }
  });
}
