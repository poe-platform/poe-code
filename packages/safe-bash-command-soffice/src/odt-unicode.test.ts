import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

function document(text: string) {
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`
    <office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
      xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0">
      <office:automatic-styles>
        <style:style style:name="P" style:family="paragraph"><style:text-properties style:text-scale="100%"/></style:style>
        <style:style style:name="T" style:family="text"><style:text-properties style:text-scale="100%"/></style:style>
      </office:automatic-styles>
      <office:body><office:text>
        <text:p>${text}</text:p>
        <text:p><text:span>${text}</text:span></text:p>
        <text:p text:style-name="P">${text}</text:p>
        <text:p><text:span text:style-name="T">${text}</text:span></text:p>
      </office:text></office:body>
    </office:document-content>`)});
}

function check(pdf: PdfDocument, text: string) {
  assert.equal(pdf.pageCount, 1);
  assert.equal(pdf.extractText().trim(), Array<string>(4).fill(text).join("\n"));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
  assert.equal(baselines.length, 4);
  const lines = baselines.map(y => glyphs.filter(glyph => glyph.baselineY === y));
  for (const line of lines) {
    assert.equal(line.map(glyph => glyph.unicode).join(""), text);
    for (const [index, glyph] of line.entries()) {
      const control = lines[2]![index]!;
      if (glyph.unicode.trim()) assert.equal(glyph.fontName, control.fontName);
      assert.equal(glyph.fontSize, control.fontSize);
      assert.ok(Math.abs(glyph.matrix[4] - control.matrix[4]) < 0.01, `glyph ${index} position`);
    }
  }
}

for (const text of ["ı İ", "Ā ā Ł ł", "Ș ș Ţ ţ", "Ω Σ σ", "Ж я Ю", "Test ABC ? café €", "AıB ΩC ЖD 東京E"])
it(`preserves unstyled synchronous ODT Unicode and neighboring text: ${text}`, () => {
  const input = document(text), original = input.slice();
  const files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/output/input.pdf"]);
  check(PdfDocument.load(files.get("/output/input.pdf")!), text);
});

for (const route of ["async", "file", "command"] as const)
it(`preserves unstyled ODT Unicode through ${route}`, async () => {
  const text = "Aı İ Āā Łł Șș Ţţ ΩΣσ ЖяЮZ", input = document(text), original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  if (route === "async") {
    const files = new Map([["/input.odt", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    check(PdfDocument.load(files.get("/input.pdf")!), text);
    assert.deepEqual(input, original);
    return;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    check(PdfDocument.load(await readFuseFile(fs, "/input.pdf")), text);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
  } finally { await fs.destroy(); }
});
