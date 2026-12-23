import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli} from "./index.js";
import reference from "./fixtures/docx-picture-following-paragraph.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];

for (const expected of reference.cases) it(`places paragraphs after a DOCX cell picture at their own origin (${expected.name})`, async () => {
  const input = new Uint8Array(Buffer.from(expected.input, "base64")), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const files = new Map([["/doc.docx", input]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/doc.docx"), original);
  const pdf = PdfDocument.load(files.get("/doc.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const {glyphs, images} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(g => g.unicode).join(""), expected.glyphs.map(g => g.text).join(""));
  assert.equal(images.length, expected.images.length);
  for (const [index, image] of images.entries()) {
    assert.deepEqual(image.matrix.slice(0, 4), expected.images[index]!.matrix.slice(0, 4));
    assert.deepEqual([image.width, image.height], [expected.images[index]!.width, expected.images[index]!.height]);
    const pixels = decodePngImage(readZipArchiveEntries(input).get("word/media/image.png")!);
    assert.deepEqual(image.decodedRgba, pixels.data);
  }
  // The following body paragraph and picture paint origin are independent gaps.
  const tableEnd = expected.glyphs.findIndex(g => g.text === "A");
  for (const [index, glyph] of glyphs.slice(0, tableEnd).entries()) {
    const recorded = expected.glyphs[index]!;
    assert.ok(Math.abs(glyph.matrix[4] - recorded.x) < 0.01, `${recorded.text} x: ${glyph.matrix[4]}, expected ${recorded.x}`);
    assert.ok(Math.abs(glyph.baselineY - recorded.baseline) < 0.01, `${recorded.text} baseline: ${glyph.baselineY}, expected ${recorded.baseline}`);
  }
});

for (const mode of ["success", "output limit", "cancel"] as const) it(`keeps picture-cell command output atomic (${mode})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(Buffer.from(reference.cases[0]!.input, "base64")), saved = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    await writeFuseFile(fs, "/doc.pdf", saved);
    if (mode === "cancel") controller.abort(new Error("cancel picture cell"));
    let stderr = "";
    const conversion = createSofficeCommand({limits: mode === "output limit" ? {maxOutputBytes: 100} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (mode === "success") {
      assert.equal((await conversion).exitCode, 0, stderr);
      const {glyphs} = PdfDocument.load(await readFuseFile(fs, "/doc.pdf")).getPage(0).evaluateDisplayList();
      assert.deepEqual(glyphs.filter(g => ["L", "R"].includes(g.unicode)).map(g => [g.unicode, g.matrix[4], g.baselineY]),
        [["L", 60, 689.75], ["R", 132, 725.75]]);
    } else {
      await assert.rejects(async () => conversion, {message: mode === "cancel" ? "cancel picture cell" : "Output byte limit exceeded"});
      assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), saved);
    }
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  } finally { await fs.destroy(); }
});
