import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, measureStandard14TextWidth } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const mode of ["command", "async", "sync"] as const)
for (const [property, normal] of [
  ["", false], ["<m:nor/>", true], ['<m:nor m:val="1"/>', true],
  ['<m:nor m:val="true"/>', true], ['<m:nor m:val="on"/>', true],
  ['<m:nor m:val="0"/>', false], ['<m:nor m:val="false"/>', false],
  ['<m:nor m:val="off"/>', false], ["<m:lit/>", true]
] as const)
it(`preserves variable and upright math faces (${mode}, ${property || "default"})`, async () => {
  const expression = "x/y+12345";
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
    '<w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="48"/></w:rPr><w:t>Before</w:t></w:r>' +
    `<m:oMath><m:r><m:t>a</m:t></m:r><m:r>${property ? `<m:rPr>${property}</m:rPr>` : ""}<m:t>${expression}</m:t></m:r><m:r><m:t>b</m:t></m:r></m:oMath>` +
    '<w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>')});
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    assert.equal(pdf.extractText("raw").trim().replaceAll(" ", ""), `Beforea${expression}bAfter`);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.ok(glyphs.slice(0, 6).every(g => g.fontName === "LiberationMono" && g.fontSize === 24));
    let x = glyphs[6]!.matrix[4];
    for (const [index, char] of [...`a${expression}b`].entries()) {
      const glyph = glyphs[index + 6]!, font = "ab".includes(char) || !normal && "xy".includes(char) ? "Times-Italic" : "Times-Roman";
      const operator = !normal && "+/".includes(char);
      // Separate runs reserve italic bearings in addition to the 1.2pt gap:
      // a overhangs by 0.2pt; x starts 0.5/0.75pt left; 5/b add 0.2pt each.
      if (index === 1) x += normal ? 1.9 : 2.15;
      if (index === expression.length + 1) x += 1.6;
      if (operator && char === "+") {
        assert.ok(glyph.matrix[4] > glyphs[index + 5]!.bbox[2], "plus clears the variable's ink");
        x = glyph.matrix[4];
      } else if (operator) x += 0.9;
      assert.equal(glyph.fontName, operator ? "OpenSymbol" : font === "Times-Italic" ? "LiberationSerif-Italic" : "LiberationSerif");
      assert.equal(glyph.fontSize, 12);
      assert.ok(Math.abs(glyph.matrix[4] - x) < 0.003);
      if (operator && char === "+") {
        x = glyphs[index + 7]!.matrix[4];
        assert.ok(x > glyph.bbox[2], "the numeral clears the plus ink");
      } else x += operator ? 3.333984375 + 1.07 : measureStandard14TextWidth(char, font, 12);
    }
    // The final italic b reserves 0.3pt beyond its 6pt advance.
    assert.ok(Math.abs(glyphs[8 + expression.length]!.matrix[4] - 0.1 - x - 0.3) < 0.003);
    assert.ok(glyphs.slice(8 + expression.length).every(g => g.fontName === "Carlito-Regular" && g.fontSize === 11));
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});
