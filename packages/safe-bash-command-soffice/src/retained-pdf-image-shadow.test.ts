import assert from "node:assert/strict";
import {it} from "node:test";
import {inflateSync} from "node:zlib";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {retainPdfImageShadow} from "./retained-pdf-image.js";

for (const mode of ["alpha", "opaque", "read", "write", "cancel"] as const)
it(`retains bounded picture shadow samples and preserves source alpha (${mode})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}), failure = new Error(mode);
  const original = Uint8Array.from({length: 10000}, (_, i) => [0, 64, 128, 255][i % 4]!);
  const alpha = await storage.append(original);
  let reads = 0, writes = 0;
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "read") return async (position: number, length: number) => {
      assert.ok(length <= 4096); reads++;
      if (mode === "read") throw failure;
      return target.read(position, length);
    };
    if (key === "write") return async (position: number, bytes: Uint8Array) => {
      assert.ok(bytes.length <= 4096); writes++;
      if (mode === "write") throw failure;
      if (mode === "cancel") controller.abort(failure);
      return target.write(position, bytes);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    const pending = retainPdfImageShadow(backing, {width: 100, height: 100, position: 0, size: 0, components: 3, jpeg: false, alpha: mode === "opaque" ? 0 : alpha}, 0xd02030, 75, signal);
    if (mode === "alpha" || mode === "opaque") {
      const shadow = await pending, count = shadow.width * shadow.height;
      assert.equal(count, mode === "opaque" ? 1 : 10000);
      assert.equal(reads, mode === "opaque" ? 0 : 3); assert.equal(writes, mode === "opaque" ? 1 : 3);
      assert.deepEqual(await storage.read(shadow.alpha, count), mode === "opaque" ? Uint8Array.of(191) : original.map(alpha => Math.round(alpha * 0.75)));
      assert.deepEqual(inflateSync(await storage.read(shadow.position, shadow.size)), Buffer.from(Uint8Array.from({length: count * 3}, (_, i) => [208, 32, 48][i % 3]!)));
      assert.deepEqual(await storage.read(alpha, original.length), original);
    } else await assert.rejects(pending, error => error === failure);
  } finally {await storage.close(); await fs.destroy();}
});
