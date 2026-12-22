import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument, dictGet, encodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/pdf-larger-jpeg/reference.json" with {type: "json"};
import { retainPdfImage } from "./retained-pdf-image.js";

for (const expected of reference.cases) it(`matches recorded ${expected.kind} PNG compression, lossless=${expected.lossless}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-larger-jpeg/${expected.kind}.rtf`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const filter = JSON.stringify({UseLosslessCompression: {type: "boolean", value: String(expected.lossless)}});
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", `pdf:writer_pdf_Export:${filter}`, "/input.rtf"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const images = pdf.getPage(0).evaluateDisplayList().images;
    assert.equal(images.length, 1);
    const image = images[0]!;
    assert.deepEqual([image.width, image.height], expected.dimensions);
    assert.deepEqual([Math.abs(image.matrix[0]), Math.abs(image.matrix[3])], [48, 30]);
    const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
      if (value.kind !== "stream") return false;
      const space = dictGet(value.dict, "ColorSpace");
      return space?.kind === "name" && space.decoded === "DeviceRGB";
    });
    assert.ok(stream?.kind === "stream");
    const compression = dictGet(stream.dict, "Filter");
    assert.equal(compression?.kind === "name" ? compression.decoded : undefined, expected.filter);
    if (expected.filter === "FlateDecode") assert.equal(createHash("sha256")
      .update(image.decodedRgba!.filter((_, i) => i % 4 !== 3)).digest("hex"), expected.rgbSha256);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await fs.destroy();}
});

for (const failure of [undefined, "read", "cancel"] as const) it(`bounds the padded bitmap estimate and preserves alpha (${failure ?? "success"})`, async t => {
  const width = 257, height = 64;
  const pixels = Uint8Array.from({length: width * height * 4}, (_, i) =>
    (Math.floor(i / 4) % width % 16 < 8 ? [255, 0, 0, 128] : [0, 0, 255, 128])[i % 4]!);
  const input = encodePng({width, height, data: pixels.slice()});
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("bitmap comparison failed");
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: new AbortController().signal}, 1);
  try {
    const position = await storage.append(input), read = storage.read.bind(storage);
    let compared = false;
    t.mock.method(storage, "read", async (offset: number, length: number) => {
      assert.ok(length <= 16384);
      if (length === width * 3) {
        compared = true;
        if (failure === "read") throw reason;
        if (failure === "cancel") controller.abort(reason);
      }
      return read(offset, length);
    });
    const result = retainPdfImage(storage, {position, size: input.length, width: 48, height: 30}, controller.signal, false, 90);
    if (failure) await assert.rejects(result, error => error === reason);
    else {
      const image = await result;
      assert.ok(image && "jpeg" in image);
      assert.equal(image.jpeg, false);
      assert.deepEqual(new Uint8Array(inflateSync(await read(image.position, image.size))), pixels.filter((_, i) => i % 4 !== 3));
      const alpha = pixels.filter((_, i) => i % 4 === 3);
      for (let offset = 0; offset < alpha.length; offset += 16384) {
        const chunk = alpha.subarray(offset, offset + 16384);
        assert.deepEqual(await read(image.alpha + offset, chunk.length), chunk);
      }
    }
    assert.ok(compared);
    assert.deepEqual(await read(position, input.length), input);
  } finally {await storage.close();}
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  await fs.destroy();
});

for (const failure of ["limit", "cancel"] as const) it(`keeps source and previous output on fallback publication ${failure}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/pdf-larger-jpeg/solid.rtf", import.meta.url)));
  const previous = new TextEncoder().encode("previous PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel fallback publication");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":false}', "/input.rtf"], {
      filesystem: {...fs, async publish(...args) {controller.abort(reason); return fs.publish!(...args);}},
      signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message === "Output byte limit exceeded");
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await fs.destroy();}
});

for (const route of ["file", "async", "sync"] as const) it(`retains solid PNG pixels through the ${route} SDK`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/pdf-larger-jpeg/solid.rtf", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]);
  const args = ["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":false,"Quality":90}', "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    const image = pdf.getPage(0).evaluateDisplayList().images[0]!;
    assert.equal(createHash("sha256").update(image.decodedRgba!.filter((_, i) => i % 4 !== 3)).digest("hex"),
      reference.cases.find(value => value.kind === "solid")!.rgbSha256);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(files.get("/input.rtf"), input);
  } finally {await fs.destroy();}
});
