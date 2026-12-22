import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/rtf-bitmap-origin/reference.json" with {type: "json"};

// Recorded Matbee 2.7.2 / LibreOffice WASM, with explicit lossless PDF export.
// These are image CTMs, not clipped bounds: the separate Writer frame clip
// must not be mistaken for a size change or included in the paint translation.
const format = 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}';
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

for (const route of ["command", "sync", "file", "async"] as const)
for (const expected of route === "command" || route === "sync" ? reference : reference.slice(0, 1))
it(`matches recorded RTF bitmap origin without resizing (${expected.id}, ${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/rtf-bitmap-origin/${expected.id}.rtf`, import.meta.url)));
  assert.equal(hash(input), expected.inputSha256);
  const original = input.slice(), previous = new TextEncoder().encode("existing PDF");
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input], ["/input.pdf", previous]]);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", format, "/input.rtf"];
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    const pdf = PdfDocument.load(output), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), expected.text);
    const buffered = route === "sync" || route === "async";
    assert.equal(hash(new TextEncoder().encode(JSON.stringify(display.glyphs.map(glyph => [glyph.unicode, glyph.matrix, glyph.fontName, glyph.fontSize])))), expected.textPaintSha256[buffered ? "sync" : "file"]);
    assert.equal(display.images.length, 1);
    const image = display.images[0]!;
    assert.equal(image.width, 64); assert.equal(image.height, 40);
    assert.equal(hash(image.decodedRgba!.filter((_, index) => index % 4 !== 3)), expected.rgbSha256);
    const matrix = [...expected.matrix];
    // Preserve the buffered renderer's existing six-point cell padding;
    // this regression changes bitmap paint, not table/text layout.
    if (buffered && expected.id.startsWith("cell-")) matrix[5]! -= 6;
    for (const [index, value] of matrix.entries())
      assert.ok(Math.abs(image.matrix[index]! - value) < 0.0001, `image CTM[${index}]: ${image.matrix[index]} vs ${value}`);
  } finally {await fs.destroy();}
});
