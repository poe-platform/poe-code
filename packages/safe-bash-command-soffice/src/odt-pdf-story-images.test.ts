import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createLibreofficeCommand, createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import expected from "./fixtures/odt-docx-story-images/expected.json" with {type: "json"};

// Decoded PNG RGB hash from direct ODT PDFs recorded with Matbee 2.7.2 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0 (no DOCX/RTF reread).
// JPEGs stay encoded: verify the original bytes instead of comparing this
// evaluator's JPEG rounding against the reference's decoded RGB stream.
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-story-images/${name}.odt`, import.meta.url)));

async function convert(input: Uint8Array, mode: "command" | "libreoffice" | "file" | "async" | "sync" = "command") {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    const args = ["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "--outdir", "/", "/input.odt"];
    let output: Uint8Array;
    if (mode === "sync" || mode === "async") {
      const files = new Map([["/input.odt", input]]);
      const result = mode === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.odt"), original);
      output = files.get("/input.pdf")!;
    } else {
      await writeFuseFile(fs, "/input.odt", input);
      let diagnostic = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
      const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await (mode === "libreoffice" ? createLibreofficeCommand() : createSofficeCommand()).execute({command: mode === "libreoffice" ? mode : "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      assert.equal((await readFuseDirectory(fs, "/")).length, 2);
      output = await readFuseFile(fs, "/input.pdf");
    }
    assert.deepEqual(input, original);
    return PdfDocument.load(output);
  } finally {await fs.destroy();}
}

function check(pdf: PdfDocument, sample: typeof expected[number]) {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(display.images.length, sample.pictures.length);
  const text = display.glyphs.map(glyph => glyph.unicode).join("");
  for (const marker of sample.body) assert.ok(text.includes(marker), marker);
  for (const part of sample.order) if ("text" in part) assert.ok(text.includes(part.text!.trim()), part.text);
  for (const [index, image] of display.images.entries()) {
    const picture = sample.pictures[index]!;
    assert.deepEqual([image.width, image.height], [24, 12]);
    if (picture.path.endsWith(".jpeg")) assert.ok([...pdf.cos.objects.values()].some(object =>
      object.value.kind === "stream" && createHash("sha256").update(object.value.rawBytes).digest("hex") === picture.sha256), "original JPEG bytes preserve source pixels");
    else assert.equal(createHash("sha256").update(image.decodedRgba!.filter((_, at) => at % 4 !== 3)).digest("hex"), "1d4992b49b354ae5df3fcbd883baf504bda1e83ca64d11c40bef1c3955f79b7b");
    assert.deepEqual(image.matrix.slice(0, 4), [picture.widthPoints, 0, 0, picture.heightPoints]);
    const before = display.glyphs.find(glyph => glyph.unicode === "B" && Math.abs(glyph.baselineY - image.matrix[5]) < 0.1);
    const after = display.glyphs.find(glyph => glyph.unicode === "A" && Math.abs(glyph.baselineY - image.matrix[5]) < 0.1);
    assert.ok(before && before.matrix[4] < image.matrix[4], "Before precedes the picture");
    assert.ok(after && after.matrix[4] >= image.matrix[4] + image.matrix[0], "After follows the picture");
    if (sample.story !== "body") {
      const body = display.glyphs.filter(glyph => Math.abs(glyph.baselineY - image.matrix[5]) > 0.1);
      assert.ok(body.length);
      if (sample.story === "header") assert.ok(body.every(glyph => glyph.bbox[3] < image.matrix[5]), "body stays below the header");
      else assert.ok(body.every(glyph => glyph.bbox[1] > image.matrix[5] + image.matrix[3]), "body stays above the footer");
    }
  }
  if (sample.pictures.length === 2) {
    const middle = display.glyphs.find(glyph => glyph.unicode === "M")!;
    assert.ok(middle.matrix[4] >= display.images[0]!.matrix[4] + display.images[0]!.matrix[0]);
    assert.ok(middle.matrix[4] < display.images[1]!.matrix[4]);
  }
}

for (const sample of expected) test(`direct ODT PDF preserves recorded story image pixels, sizes and order: ${sample.name}`, async () => {
  check(await convert(await fixture(sample.name)), sample);
});

// The synchronous ODT reader has no page-story support. Its body-image controls
// exercise the other PDF renderer without introducing a second story parser.
for (const sample of expected.filter(sample => sample.story === "body")) test(`synchronous ODT PDF preserves body picture control: ${sample.name}`, async () => {
  check(await convert(await fixture(sample.name), "sync"), sample);
});

for (const mode of ["file", "async", "libreoffice"] as const) test(`ODT PDF story images through ${mode}`, async () => {
  const sample = expected.find(sample => sample.name === "footer-arial-two-images")!;
  check(await convert(await fixture(sample.name), mode), sample);
});

for (const failure of ["missing-image", "invalid-image", "output-limit", "cancel"] as const) test(`ODT PDF story image ${failure} preserves source and previous output`, async () => {
  const entries = readZipArchiveEntries(await fixture("header-arial-png"));
  if (failure === "missing-image") entries.delete("Pictures/picture.png");
  if (failure === "invalid-image") entries.set("Pictures/picture.png", Uint8Array.of(1, 2, 3));
  const input = createStoredZipArchive(Object.fromEntries(entries)), previous = Uint8Array.of(4, 5, 6);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancel") controller.abort(new Error("cancelled"));
    const operation = createSofficeCommand({limits: failure === "output-limit" ? {maxOutputBytes: 100} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancel" || failure === "output-limit") await assert.rejects(async () => operation);
    else assert.equal((await operation).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});
