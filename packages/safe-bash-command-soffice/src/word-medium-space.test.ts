import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";
import reference from "./fixtures/word-medium-space/metrics.json" with {type: "json"};

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The DOCX inputs
// were exported by that converter; tests never run the reference tool.
const inputs = await Promise.all(reference.map(sample => readFile(new URL(`./fixtures/word-medium-space/${sample.file}`, import.meta.url)).then(bytes => new Uint8Array(bytes))));
for (const [index, sample] of reference.entries()) it(`preserves recorded medium-space metrics: ${sample.file}`, async () => {
  const input = inputs[index]!;
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const pdf = PdfDocument.load((await convert(input, sample.file))!);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  assert.equal(glyphs.map(g => g.unicode).join(""), "A\u205fB");
  const blank = glyphs[1]!, expected = sample.glyphs[1]!;
  assert.ok(Math.abs(blank.advanceWidth - (sample.glyphs[2]!.x - expected.x)) < 0.001, `blank width ${blank.advanceWidth}, expected ${sample.glyphs[2]!.x - expected.x}`);
  for (const [i, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[i]!;
    assert.equal(glyph.fontName.split("+").at(-1), expected.font);
    assert.equal(glyph.fontSize, expected.size);
    assert.ok(Math.abs(glyph.baselineY - expected.y) < 0.001);
    for (const [channel, value] of Object.entries({r: 0x34 / 255, g: 0x66 / 255, b: 0xa3 / 255})) assert.ok(Math.abs(glyph.color[channel as "r" | "g" | "b"] - value) < 0.00001);
  }
  // Letter metrics and the historical ODT 0.1pt origin are independent of
  // the blank advance. Compare the actual space and its following origin.
  assert.ok(Math.abs(glyphs[2]!.matrix[4] - blank.matrix[4] - (sample.glyphs[2]!.x - expected.x)) < 0.001);
});

for (const [family, width] of [["Courier New", 7.2], ["Arial", 3.324], ["Times New Roman", 3]] as const)
it(`keeps medium, ordinary, en and em spaces distinct in ${family}`, () => {
  const text = "A \u205f \u2002B\u205f\u2003C";
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="24"/><w:kern w:val="0"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p></w:body></w:document>`)});
  const files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), text);
  for (const glyph of glyphs) {
    const expected = new Map([["\u205f", 2.664], [" ", width], ["\u2002", 6], ["\u2003", 12]]).get(glyph.unicode);
    if (expected !== undefined) assert.ok(Math.abs(glyph.advanceWidth - expected) < 0.001);
  }
});

for (const failure of ["limit", "cancel"] as const) it(`keeps medium-space input and existing output intact on ${failure}`, async () => {
  await convert(inputs[0]!, reference[0]!.file, failure);
});

async function convert(input: Uint8Array, file: string, failure?: "limit" | "cancel") {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const path = `/${file}`, output = `/${file.slice(0, file.lastIndexOf("."))}.pdf`;
  const controller = new AbortController();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, path, input); await writeFuseFile(fs, output, previous);
    if (failure === "cancel") controller.abort();
    const execute = async () => createSofficeCommand({limits: failure === "limit" ? {maxOutputBytes: 1000} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "pdf", path]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (failure) await assert.rejects(execute, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    else assert.equal((await execute()).exitCode, 0, diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, path), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [file, output.slice(1)].sort());
    const bytes = await readFuseFile(fs, output);
    if (failure) assert.deepEqual(bytes, previous);
    else return bytes;
  } finally {await fs.destroy();}
}
