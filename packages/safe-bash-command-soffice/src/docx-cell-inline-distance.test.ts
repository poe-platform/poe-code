import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-cell-inline-distance/reference.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
function fixture(index: number) {
  const expected = reference.cases[index]!;
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-cell-inline-distance/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  return input;
}
async function convert(index: number, sync = false) {
  const input = fixture(index), original = input.slice(), files = new Map([["/doc.docx", input]]);
  const result = sync ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/doc.docx"), original);
  const pdf = PdfDocument.load(files.get("/doc.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList(), expected = reference.cases[index]!;
  assert.equal(display.images.length, 1);
  const image = display.images[0]!, pixels = decodePngImage(readZipArchiveEntries(input).get("word/media/image.png")!);
  assert.deepEqual(image.matrix.slice(0, 4), expected.image.matrix.slice(0, 4));
  assert.deepEqual([image.width, image.height], [expected.image.width, expected.image.height]);
  assert.deepEqual(image.decodedRgba, pixels.data);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), expected.text);
  return display;
}

it("applies the recorded omitted-distance inset inside DOCX cells without changing the cell origin", async () => {
  const [omitted, zero, margin72] = await Promise.all([convert(0), convert(1), convert(2)]);
  const x = (display: typeof zero) => display.images[0]!.matrix[4]!;
  const expectedInset = reference.cases[0]!.image.matrix[4]! - reference.cases[1]!.image.matrix[4]!;
  assert.ok(Math.abs(x(omitted) - x(zero) - expectedInset) < 0.001, `omitted-distance inset: ${x(omitted) - x(zero)}`);
  // The independent 0.6pt cell-origin residual is outside this distance fix.
  assert.equal(x(zero), 60.5);
  assert.equal(x(margin72) - x(zero), 18);
  assert.deepEqual(omitted.glyphs, zero.glyphs);
  assert.equal(omitted.images[0]!.matrix[5], zero.images[0]!.matrix[5]);
  for (const [index, display] of [omitted, zero, margin72].entries())
    assert.ok(Math.abs(display.images[0]!.matrix[5]! - reference.cases[index]!.image.matrix[5]!) < 0.1);
});

it("preserves the independent synchronous picture-distance control", async () => {
  const omitted = await convert(0, true), zero = await convert(1, true);
  assert.ok(Math.abs(omitted.images[0]!.matrix[4]! - zero.images[0]!.matrix[4]! - 9.05) < 0.001);
  assert.deepEqual(omitted.glyphs, zero.glyphs);
});

for (const mode of ["success", "output limit", "cancel"] as const) it(`keeps cell-picture command output atomic (${mode})`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture(0), saved = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/doc.docx", input);
  await writeFuseFile(fs, "/doc.pdf", saved);
  const controller = new AbortController();
  if (mode === "cancel") controller.abort(new Error("cancel cell picture"));
  let stderr = "";
  const conversion = createSofficeCommand({limits: mode === "output limit" ? {maxOutputBytes: 100} : {}}).execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""),
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  if (mode === "success") {
    const result = await conversion;
    assert.equal(result.exitCode, 0, stderr);
    const display = PdfDocument.load(await readFuseFile(fs, "/doc.pdf")).getPage(0).evaluateDisplayList();
    assert.equal(display.images[0]!.matrix[4], 69.55);
  } else {
    await assert.rejects(async () => await conversion, {message: mode === "cancel" ? "cancel cell picture" : "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), saved);
  }
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
});
