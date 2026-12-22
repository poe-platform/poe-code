import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodePngImage } from "@poe-code/image-ast";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 (LibreOffice WASM 24.8.8):
// the original RTF and WASM-generated DOCX/ODT all select DCTDecode for bare
// PDF, empty JSON and Quality-only JSON. Explicit true selects FlateDecode.
// Keep the original inputs; JPEG quality/sampling and page placement are separate.
const source = decodePngImage(new Uint8Array(readFileSync(new URL("./fixtures/pdf-default-compression/source.png", import.meta.url)))).data;
const cases = [
  ["pdf", false],
  ["pdf:writer_pdf_Export:{}", false],
  ['pdf:writer_pdf_Export:{"Quality":{"type":"long","value":"90"}}', false],
  ['pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}', true],
  ['pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"false"}}', false],
  ['pdf:writer_pdf_Export:{"UseLosslessCompression":true}', true],
  ['pdf:writer_pdf_Export:{"UseLosslessCompression":false}', false]
] as const;

function checkPdf(bytes: Uint8Array, lossless = false) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const images = pdf.getPage(0).evaluateDisplayList().images;
  assert.equal(images.length, 1);
  const image = images[0]!;
  assert.deepEqual([image.width, image.height], [64, 40]);
  assert.ok(Math.abs(Math.abs(image.matrix[0]) - 48) < 0.02);
  assert.ok(Math.abs(Math.abs(image.matrix[3]) - 30) < 0.02);
  const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
    if (value.kind !== "stream") return false;
    const subtype = dictGet(value.dict, "Subtype");
    return subtype?.kind === "name" && subtype.decoded === "Image";
  });
  assert.ok(stream?.kind === "stream");
  const filter = dictGet(stream.dict, "Filter");
  assert.equal(filter?.kind === "name" ? filter.decoded : undefined, lossless ? "FlateDecode" : "DCTDecode");
  assert.ok(image.decodedRgba);
  if (lossless) assert.deepEqual(image.decodedRgba, source);
  return image.matrix;
}

for (const extension of ["rtf", "docx", "odt"]) {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-default-compression/pattern.${extension}`, import.meta.url)));
  it(`defaults ${extension} PDF images to lossy compression and honors explicit lossless`, async t => {
    const fs = createMemoryFuseFileSystem();
    const path = `/input.${extension}`;
    await writeFuseFile(fs, path, input);
    let matrix: readonly number[] | undefined;
    try {
      for (const [format, lossless] of cases) await t.test(format, async () => {
        const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(["--headless", "--convert-to", format, path]),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
        });
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, path), input);
        const current = checkPdf(await readFuseFile(fs, "/input.pdf"), lossless);
        if (matrix) assert.deepEqual(current, matrix);
        else matrix = current;
      });
    } finally {await fs.destroy();}
  });
}

const input = new Uint8Array(readFileSync(new URL("./fixtures/pdf-default-compression/pattern.docx", import.meta.url)));
it("uses the same omitted compression default through file and byte APIs", async () => {
  const args = ["--convert-to", "pdf:writer_pdf_Export:{}", "/input.docx"];
  const files = new Map([["/input.docx", input.slice()]]);
  const bytes = await runSofficeCli(args, files);
  assert.equal(bytes.exitCode, 0, bytes.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  checkPdf(files.get("/input.pdf")!);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    checkPdf(await readFuseFile(fs, "/input.pdf"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["limit", "cancel"] as const) it(`preserves source and previous PDF on default-compression ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = new TextEncoder().encode("previous PDF"), failure = new Error("cancel PDF publication");
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  let publishing = false;
  try {
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: {...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
        publishing = true;
        if (mode === "cancel") controller.abort(failure);
        return fs.publish!(...args);
      }}, signal: controller.signal, limits: mode === "limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof Error && error.message.toLowerCase().includes("limit"));
    if (mode === "cancel") assert.ok(publishing);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    const entries = await readFuseDirectory(fs, "/");
    assert.deepEqual(entries.map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
