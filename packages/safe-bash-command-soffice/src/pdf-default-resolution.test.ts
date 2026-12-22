import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 (LibreOffice WASM 24.8.8):
// the original RTF and WASM-generated DOCX/ODT place a 600x400 RGB PNG at
// 72x48pt. Bare PDF, empty JSON and lossless-only filters reduce to 300x200.
// Lossless pixels match explicit 300 DPI exactly; false preserves source RGB.
const reducedRgb = "1ef072432799bfe059a4113827a794f124be27f9ce4175b4dbb76037cfee9a7f";
const originalRgb = "421d7d63bedb8b5d41a51f8e18e23f5e55ead7577c5594d01e546e75ebb9f23b";
const cases = [
  ["pdf", true, undefined],
  ["pdf:writer_pdf_Export:{}", true, undefined],
  ['pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}', true, reducedRgb],
  ['pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"},"ReduceImageResolution":{"type":"boolean","value":"false"}}', false, originalRgb],
  ['pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"},"ReduceImageResolution":{"type":"boolean","value":"true"},"MaxImageResolution":{"type":"long","value":"300"}}', true, reducedRgb]
] as const;

function checkPdf(bytes: Uint8Array, reduced = true, rgbHash?: string) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const images = pdf.getPage(0).evaluateDisplayList().images;
  assert.equal(images.length, 1);
  const image = images[0]!;
  assert.deepEqual([image.width, image.height], reduced ? [300, 200] : [600, 400]);
  assert.ok(Math.abs(image.matrix[0] - 72) < 0.02);
  assert.ok(Math.abs(image.matrix[3] - 48) < 0.02);
  assert.ok(image.decodedRgba);
  if (rgbHash) assert.equal(createHash("sha256").update(image.decodedRgba.filter((_, i) => i % 4 !== 3)).digest("hex"), rgbHash);
  return image.matrix;
}

for (const extension of ["rtf", "docx", "odt"]) {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-default-resolution/input.${extension}`, import.meta.url)));
  it(`defaults ${extension} PDF images to 300 DPI while honoring explicit reduction controls`, async t => {
    const fs = createMemoryFuseFileSystem(), path = `/input.${extension}`;
    await writeFuseFile(fs, path, input);
    let matrix: readonly number[] | undefined;
    try {
      for (const [format, reduced, hash] of cases) await t.test(format, async () => {
        const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(["--headless", "--convert-to", format, path]),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
        });
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, path), input);
        const current = checkPdf(await readFuseFile(fs, "/input.pdf"), reduced, hash);
        if (matrix) assert.deepEqual(current, matrix);
        else matrix = current;
      });
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [path.slice(1), "input.pdf"].sort());
    } finally {await fs.destroy();}
  });
}

const input = new Uint8Array(readFileSync(new URL("./fixtures/pdf-default-resolution/input.docx", import.meta.url)));
it("uses default image reduction through the file and byte APIs", async () => {
  const args = ["--convert-to", cases[2][0], "/input.docx"];
  const files = new Map([["/input.docx", input.slice()]]);
  const bytes = await runSofficeCli(args, files);
  assert.equal(bytes.exitCode, 0, bytes.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  checkPdf(files.get("/input.pdf")!, true, reducedRgb);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    checkPdf(await readFuseFile(fs, "/input.pdf"), true, reducedRgb);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["limit", "cancel"] as const) it(`preserves source and previous PDF on default-reduction ${mode}`, async () => {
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
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
