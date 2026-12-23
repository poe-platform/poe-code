import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {inflateSync} from "node:zlib";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {decodePngImage} from "@poe-code/image-ast";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {retainPdfImage} from "./retained-pdf-image.js";

const media = (codec: string) => [...readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-gif-pdf/body-${codec}.docx`, import.meta.url))))]
  .find(([name]) => name.startsWith("word/media/"))![1];

it("retains static GIF pixels losslessly without modifying source bytes", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  const gif = media("gif-indexed"), png = decodePngImage(media("png-plain"));
  try {
    const position = await storage.append(gif);
    const result = await retainPdfImage(storage, {position, size: gif.length, width: 48, height: 24}, signal);
    assert.ok(result);
    assert.deepEqual([result.width, result.height, result.jpeg, result.alpha], [80, 40, false, 0]);
    assert.deepEqual(inflateSync(await storage.read(result.position, result.size)), Buffer.from(png.data.filter((_, i) => i % 4 !== 3)));
    assert.deepEqual(await storage.read(position, gif.length), gif);
  } finally {await storage.close(); await fs.destroy();}
});

for (const mode of ["read", "write", "allocate", "cancel"] as const) it(`propagates GIF backing ${mode} failure`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}), gif = media("gif-indexed");
  const failure = new Error("GIF backing failure"); let reads = 0;
  try {
    const position = await storage.append(gif);
    const backing = new Proxy(storage, {get(target, key) {
      if (key === "read") return async (offset: number, length: number) => {
        assert.ok(length <= 16384);
        if (++reads === 2) {
          if (mode === "cancel") controller.abort(failure);
          if (mode === "read") throw failure;
        }
        return target.read(offset, length);
      };
      if (key === "allocate" && mode === "allocate") return () => {throw failure;};
      if (key === "write" && mode === "write") return async () => {throw failure;};
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(retainPdfImage(backing, {position, size: gif.length, width: 48, height: 24}, signal), error => error === failure);
  } finally {await storage.close(); await fs.destroy();}
});
