import { expect, test } from "vitest";
import { createReadOnlyMemoryFuseFileSystem } from "../src/core.js";
import { readFuseFile, resolveFusePath } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, removeFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";

const encoder = new TextEncoder();

for (const snapshot of [false, true]) {
  test(`raw ${snapshot ? "snapshot" : "ordinary"} reads do not alias borrowed Node buffers`, async () => {
    const data = Buffer.from("mapped font bytes");
    const fs = createReadOnlyMemoryFuseFileSystem({ "/fonts/sub/font.ttf": data });
    const file = await resolveFusePath(fs, "/fonts/sub/font.ttf");
    const handle = snapshot ? await fs.openSnapshot!(file.ino) : await fs.open(file.ino);
    const content = await fs.read(file.ino, handle, 7n, 4);
    expect(Array.from(content)).toEqual(Array.from(encoder.encode("font")));
    content.fill(88);
    expect(data.toString()).toBe("mapped font bytes");
    await fs.release(file.ino, handle);
    await fs.forget(file.ino, 1);
    await fs.destroy();
  });
}

test("borrowed parent directories retain their paths", async () => {
  const fs = createReadOnlyMemoryFuseFileSystem({ "/fonts/sub/font.ttf": new Uint8Array() });
  for (const path of ["/fonts", "/fonts/sub"]) {
    const directory = await resolveFusePath(fs, path);
    expect(new TextDecoder().decode((await fs.getpath!(directory.ino)).bytes())).toBe(path);
    await fs.forget(directory.ino, 1);
  }
  await fs.destroy();
});

test("immutable assets are borrowed without reading their content during construction", async () => {
  const data = encoder.encode("mapped font bytes");
  let canRead = false;
  const mapped = new Proxy(data, {
    get(target, key) {
      if (!["buffer", "byteOffset", "byteLength"].includes(String(key)) && !canRead) throw new Error("asset read during construction");
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const fs = createReadOnlyMemoryFuseFileSystem({ "/fonts/字.ttf": mapped });
  canRead = true;
  const content = await readFuseFile(fs, "/fonts/字.ttf");
  expect(content).toEqual(data);
  content.fill(0);
  expect(await readFuseFile(fs, "/fonts/字.ttf")).toEqual(data);
  const file = await resolveFusePath(fs, "/fonts/字.ttf");
  expect(file.attr.size).toBe(BigInt(data.length));
  const handle = await fs.open(file.ino);
  await fs.forget(file.ino, 1);
  expect(await fs.read(file.ino, handle, 7n, 4)).toEqual(encoder.encode("font"));
  await fs.release(file.ino, handle);
  await expect(mkdirFusePath(fs, "/extra")).rejects.toMatchObject({ code: "EROFS" });
  await expect(removeFusePath(fs, "/fonts/字.ttf")).rejects.toMatchObject({ code: "EROFS" });
  await expect(setattrFusePath(fs, "/fonts/字.ttf", { size: 1n })).rejects.toMatchObject({ code: "EROFS" });
  await fs.destroy();
  expect(data).toEqual(encoder.encode("mapped font bytes"));
});

for (const path of ["relative", "/", "/a/", "/a//b", "/a/../b", "/./b", "/a\0b", "/\ud800"]) {
  test(`rejects ambiguous asset path ${JSON.stringify(path)}`, () => {
    expect(() => createReadOnlyMemoryFuseFileSystem({ [path]: new Uint8Array() })).toThrowError(expect.objectContaining({ code: "EINVAL" }));
  });
}

test("rejects file/directory collisions in either insertion order", () => {
  const bytes = encoder.encode("keep");
  for (const files of [{ "/a": bytes, "/a/b": bytes }, { "/a/b": bytes, "/a": bytes }]) {
    expect(() => createReadOnlyMemoryFuseFileSystem(files)).toThrow();
    expect(bytes).toEqual(encoder.encode("keep"));
  }
});
