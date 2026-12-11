import { deflateSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, createQuotaFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { trackAnonymousFiles } from "../../testing/fuse.js";
import { cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";
import { renderDisplayListToBitmap } from "./raster.js";
import { encodeSvgImageChunks } from "./svg-image-stream.js";

function scan(width: number, height: number, stencil = false) {
  const document = PdfDocument.create(), page = document.addPage([17, 19]);
  const samples = Uint8Array.from({ length: Math.ceil(width / 8) * height }, (_, i) => i * 37);
  const image = cosStream(deflateSync(samples), { dict: cosDict({
    Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(width), Height: cosNumber(height),
    BitsPerComponent: cosNumber(1), ColorSpace: cosName("DeviceGray"), Filter: cosName("FlateDecode"),
    ...(stencil ? { ImageMask: cosBool(true) } : { Decode: cosArray([cosNumber(0.2), cosNumber(0.8)]) })
  }) });
  dictSet(page.pageDict, "Resources", cosDict({
    XObject: cosDict({ Scan: document.cos.allocateObject(image) }),
    ExtGState: cosDict({ Half: cosDict({ ca: cosNumber(0.6) }) })
  }));
  page.setRawContentStream(new TextEncoder().encode("/Half gs 0.1 0.7 0.3 rg 17 0 0 19 0 0 cm /Scan Do"));
  return { document, page };
}

it.each([false, true])("preserves odd-width packed colors, alpha, SVG and both raster samplers (stencil=%s)", async stencil => {
  const original = scan(37, 29, stencil), input = original.document.save(), fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", input);
  const live = trackAnonymousFiles(fs), source = await PdfFileSource.open(fs, "/input.pdf");
  const storage = { fs, directory: "/scratch" }, document = await PdfRetainedDocument.open(source, storage);
  const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
  try {
    const page = (await document.pages().next()).value!, display = original.page.evaluateDisplayList();
    for (const splashImageSampling of [false, true]) for (const scale of [0.25, 2]) {
      const options = { scale, splashImageSampling, transparent: true };
      const preview = await renderRetainedPagePixels(page, storage, { ...options, imageStorage: backing, tileSize: 8 });
      const chunks = []; for await (const chunk of preview.pixels) chunks.push(chunk);
      expect(new Uint8Array(Buffer.concat(chunks))).toEqual(renderDisplayListToBitmap(display, options).data);
    }
    for await (const event of page.evaluateSteps(storage, { imageStorage: backing, chunkBytes: 8 })) {
      if (event.captured || event.operation.kind !== "image") continue;
      expect(event.operation.value.storedRgba?.palette).toHaveLength(2);
      const actual = [], expected = [];
      for await (const chunk of encodeSvgImageChunks(event.operation.value, 19, storage, { chunkBytes: 7 })) actual.push(chunk);
      for await (const chunk of encodeSvgImageChunks(display.images[0]!, 19, storage, { chunkBytes: 7 })) expected.push(chunk);
      expect(Buffer.concat(actual)).toEqual(Buffer.concat(expected));
    }
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(input);
  } finally { await backing.close(); await document.close(); await source.close(); }
  expect(live.size).toBe(0);
});

it.each(["write", "cancel", "limit"])("preserves the source and cleans scan staging after %s failure", async mode => {
  const original = scan(257, 129), input = original.document.save(), fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", input);
  const live = trackAnonymousFiles(fs), source = await PdfFileSource.open(fs, "/input.pdf");
  const storage = { fs, directory: "/scratch" }, document = await PdfRetainedDocument.open(source, storage);
  const controller = new AbortController(), reason = new Error("scan staging stopped");
  const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
  const allocate = backing.allocate.bind(backing), write = backing.write.bind(backing);
  let pixels = -1;
  vi.spyOn(backing, "allocate").mockImplementation(length => {
    const position = allocate(length); if (length === Math.ceil(257 * 129 / 8)) pixels = position; return position;
  });
  vi.spyOn(backing, "write").mockImplementation(async (position, bytes) => {
    await write(position, bytes);
    if (position === pixels) { if (mode === "cancel") controller.abort(reason); else throw reason; }
  });
  try {
    const page = (await document.pages().next()).value!;
    const preview = await renderRetainedPagePixels(page, storage, {
      scale: 0.25, imageStorage: backing, signal: controller.signal,
      ...(mode === "limit" ? { maxImageBytes: 257 * 129 * 4 - 1 } : {})
    });
    const result = preview.pixels[Symbol.asyncIterator]().next();
    if (mode === "limit") await expect(result).rejects.toMatchObject({ code: "E_LIMIT" });
    else await expect(result).rejects.toBe(reason);
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(input);
  } finally { await backing.close(); await document.close(); await source.close(); }
  expect(live.size).toBe(0);
});

it("renders a 3700-square bilevel scan at 100 pixels within the 50 MiB quota", async () => {
  const original = PdfDocument.create(), page = original.addPage([600, 600]);
  const image = cosStream(deflateSync(new Uint8Array(Math.ceil(3700 / 8) * 3700).fill(255)), { dict: cosDict({
    Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(3700), Height: cosNumber(3700),
    BitsPerComponent: cosNumber(1), ColorSpace: cosName("DeviceGray"), Filter: cosName("FlateDecode")
  }) });
  dictSet(page.pageDict, "Resources", cosDict({ XObject: cosDict({ Scan: original.cos.allocateObject(image) }) }));
  page.setRawContentStream(new TextEncoder().encode("600 0 0 600 0 0 cm /Scan Do"));
  const input = original.save(), backing = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(backing, { maxOpenFiles: 32, maxFileBytes: 50 * 1024 * 1024 });
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", input);
  const live = trackAnonymousFiles(fs), source = await PdfFileSource.open(fs, "/input.pdf");
  const storage = { fs, directory: "/scratch" }, document = await PdfRetainedDocument.open(source, storage);
  const pixels = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 4);
  const allocate = vi.spyOn(pixels, "allocate");
  try {
    const retained = (await document.pages().next()).value!;
    const preview = await renderRetainedPagePixels(retained, storage, { dpi: 12, imageStorage: pixels });
    expect([preview.width, preview.height]).toEqual([100, 100]);
    let bytes = 0;
    for await (const chunk of preview.pixels) { expect(chunk.every(value => value === 255)).toBe(true); bytes += chunk.length; }
    expect(bytes).toBe(40000);
    expect(allocate.mock.calls.reduce((sum, [length]) => sum + length, 0)).toBeLessThan(2 * 1024 * 1024);
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(input);
  } finally { await pixels.close(); await document.close(); await source.close(); }
  expect(live.size).toBe(0);
});
