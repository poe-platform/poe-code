import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { decodeJpegImage, decodePngImage } from "@poe-code/image-ast";
import { PdfDocument, dictGet, encodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";
import { retainPdfImage } from "./retained-pdf-image.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/pdf-jpeg-chroma/${name}`, import.meta.url)));
const previous = new TextEncoder().encode("previous PDF");
const source = decodePngImage(fixture("source.png"));

function quantization(bytes: Uint8Array) {
  const tables = [];
  for (let offset = 2; offset < bytes.length;) {
    assert.equal(bytes[offset++], 255);
    const marker = bytes[offset++]!;
    if (marker === 218) break;
    const length = bytes[offset]! * 256 + bytes[offset + 1]!;
    assert.ok(length >= 2 && offset + length <= bytes.length);
    if (marker === 219) tables.push(...bytes.subarray(offset + 2, offset + length));
    offset += length;
  }
  assert.ok(tables.length);
  return tables;
}

async function convert(format: string, quality: number, route = "command", lossless = false) {
  const input = fixture(`input.${format}`), path = `/input.${format}`;
  const fs = createMemoryFuseFileSystem();
  const files = new Map([[path, input.slice()], ["/input.pdf", previous]]);
  const args = ["--headless", "--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({
    UseLosslessCompression: {type: "boolean", value: String(lossless)}, Quality: {type: "long", value: String(quality)}
  })}`, "--outdir", "/", path];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
  try {
    await writeFuseFile(fs, path, input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    assert.deepEqual(await readFuseFile(fs, path), input);
    assert.deepEqual(files.get(path), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [path.slice(1), "input.pdf"].sort());
    const pdf = PdfDocument.load(route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.images.length, 1);
    const image = display.images[0]!;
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
    return {bytes: stream.rawBytes, image};
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2.
// All three documents contain the same RGB PNG; their Q80/Q90 JPEG samples
// are identical across formats. Compare colors through the same decoder:
// encoder rounding may differ, but sampling and quantization must match.
for (const format of ["rtf", "docx", "odt"]) it(`matches Writer JPEG chroma and colors for ${format}`, async t => {
  const lossless = await convert(format, 90, "command", true);
  assert.deepEqual(new Uint8Array(inflateSync(lossless.bytes)), source.data.filter((_, i) => i % 4 !== 3));
  for (const quality of [80, 90]) {
    const reference = fixture(`q${quality}.jpg`), expected = decodeJpegImage(reference);
    const actual = await convert(format, quality), decoded = decodeJpegImage(actual.bytes);
    assert.equal(decoded.jpegSamplingFactor, "2x2,1x1,1x1");
    assert.deepEqual(quantization(actual.bytes), quantization(reference));
    assert.deepEqual(actual.image.matrix, lossless.image.matrix);
    let error = 0, maximum = 0;
    for (let i = 0; i < decoded.data.length; i++) if (i % 4 !== 3) {
      const difference = Math.abs(decoded.data[i]! - expected.data[i]!);
      error += difference; maximum = Math.max(maximum, difference);
    }
    const mean = error / (64 * 40 * 3);
    assert.ok(mean < 3, `Q${quality} RGB mean error ${mean}`);
    assert.ok(maximum <= 32, `Q${quality} RGB maximum error ${maximum}`);
    t.diagnostic(`Q${quality}: mean RGB error ${mean}, maximum ${maximum}`);
  }
});

for (const route of ["file", "bytes"]) it(`uses Writer JPEG sampling through the ${route} API`, async () => {
  const {bytes} = await convert("docx", 80, route);
  assert.equal(decodeJpegImage(bytes).jpegSamplingFactor, "2x2,1x1,1x1");
});

for (const mode of ["small", "cancel"] as const) it(`preserves ${mode} image encoding with bounded storage`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal}, 1);
  const failure = new Error("cancel chroma encoding");
  const pixels = source.data.slice(0, 16 * 10 * 4);
  const input = mode === "small" ? encodePng({width: 16, height: 10, data: pixels.slice()}) : fixture("source.png");
  const position = await storage.append(input);
  let appended = 0;
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "read") return (offset: number, length: number) => {
      assert.ok(length <= 16384); return target.read(offset, length);
    };
    if (key === "write") return (offset: number, bytes: Uint8Array) => {
      assert.ok(bytes.length <= 16384); return target.write(offset, bytes);
    };
    if (key === "append") return (bytes: Uint8Array) => {
      assert.ok(bytes.length <= 16384);
      if (mode === "cancel" && ++appended === 2) controller.abort(failure);
      return target.append(bytes);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    const operation = retainPdfImage(backing, {position, size: input.length, width: 48, height: 30}, controller.signal, false, 80);
    if (mode === "cancel") await assert.rejects(operation, error => error === failure);
    else {
      const result = await operation;
      assert.ok(result && "jpeg" in result && !result.jpeg);
      assert.deepEqual(new Uint8Array(inflateSync(await storage.read(result.position, result.size))), pixels.filter((_, i) => i % 4 !== 3));
      assert.deepEqual(await storage.read(position, input.length), input);
    }
  } finally {await storage.close();}
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  await fs.destroy();
});
