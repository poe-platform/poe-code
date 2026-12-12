import { deflateSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, createQuotaFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { trackAnonymousFiles } from "../../testing/fuse.js";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";
import { renderDisplayListToBitmap } from "./raster.js";

it.each(["rgb", "decode", "alpha", "mask", "rotate", "reflect", "skew", "cancel", "write"])("preserves %s preview pixels under bounded file storage", async mode => {
  const original = PdfDocument.create(), page = original.addPage([17, 19]);
  const samples = Uint8Array.from({ length: 512 * 256 * 3 }, (_, i) => (i * 37 + Math.floor(i / 1536) * 53) % 251);
  const image = cosStream(deflateSync(samples), { dict: cosDict({
    Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(512), Height: cosNumber(256),
    BitsPerComponent: cosNumber(8), ColorSpace: cosName("DeviceRGB"), Filter: cosName("FlateDecode"),
    ...(mode === "decode" ? { Decode: cosArray([1, 0, 0.2, 0.8, 0, 1].map(value => cosNumber(value))) } : {}),
    ...(mode === "mask" ? { Mask: cosArray([0, 125, 0, 250, 0, 250].map(value => cosNumber(value))) } : {})
  }) });
  dictSet(page.pageDict, "Resources", cosDict({ XObject: cosDict({ Scan: original.cos.allocateObject(image) }), ExtGState: cosDict({ Half: cosDict({ ca: cosNumber(0.6) }) }) }));
  const transforms: Record<string, string> = { rotate: "0 16 -18 0 18 0", reflect: "-16 0 0 18 16 0", skew: "16 2 1 18 0 0" };
  page.setRawContentStream(new TextEncoder().encode((mode === "alpha" ? "/Half gs " : "") + (transforms[mode] ?? "16.25 0 0 18.5 0.3 0.2") + " cm /Scan Do"));
  const fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), { maxOpenFiles: 32, maxFileBytes: (transforms[mode] ? 1024 : 256) * 1024 });
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", original.save());
  const live = trackAnonymousFiles(fs), source = await PdfFileSource.open(fs, "/input.pdf");
  const storage = { fs, directory: "/scratch" }, document = await PdfRetainedDocument.open(source, storage);
  const controller = new AbortController(), reason = new Error("RGB preview stopped");
  const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal });
  const allocate = backing.allocate.bind(backing), write = backing.write.bind(backing);
  let pixels = -1;
  vi.spyOn(backing, "allocate").mockImplementation(length => {
    const position = allocate(length);
    if (length === 17 * 19 * 4) pixels = position;
    return position;
  });
  vi.spyOn(backing, "write").mockImplementation(async (position, bytes) => {
    await write(position, bytes);
    if (position === pixels) {
      if (mode === "cancel") controller.abort(reason);
      if (mode === "write") throw reason;
    }
  });
  try {
    const retained = (await document.pages().next()).value!;
    const options = { scale: 1, splashImageSampling: true, transparent: true };
    const preview = await renderRetainedPagePixels(retained, storage, { ...options, imageStorage: backing, signal: controller.signal, tileSize: 8, maxResourceBytes: 32 * 1024 * 1024 });
    if (mode === "cancel" || mode === "write") {
      await expect(preview.pixels[Symbol.asyncIterator]().next()).rejects.toBe(reason);
    } else {
      const chunks = []; for await (const chunk of preview.pixels) chunks.push(chunk);
      expect(new Uint8Array(Buffer.concat(chunks))).toEqual(renderDisplayListToBitmap(page.evaluateDisplayList(), options).data);
    }
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(original.save());
  } finally { await backing.close(); await document.close(); await source.close(); }
  expect(live.size).toBe(0);
});
