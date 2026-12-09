import { writeFuseFile } from "../src/fs/fuse-runtime.js";
import { expect, it } from "vitest";
import { PythonStatTranslator } from "../src/python/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";

it("qualifies guest identities across retained backing namespaces without serializing authority", async () => {
  const first = createMemoryFuseFileSystem(), second = createMemoryFuseFileSystem();
  await writeFuseFile(first, "/file", new Uint8Array());
  await writeFuseFile(second, "/file", new Uint8Array());
  const a = await resolveFusePath(first, "/file");
  const b = await resolveFusePath(second, "/file");
  try {
    const translator = new PythonStatTranslator(2);
    const translated = translator.translate(a);
    expect(translator.translate(a)).toEqual(translated);
    expect(translator.translate(b).ino).not.toBe(translated.ino);
    expect(translated).not.toHaveProperty("revision");
    expect(translated).not.toHaveProperty("attr");
    expect(translated).not.toHaveProperty("identityDomain");
    expect(() => translator.translate({ ...a, attr: { ...a.attr, identityDomain: {} } })).toThrowError(expect.objectContaining({ code: "EFBIG" }));
  } finally { await Promise.all([a.forget(), b.forget()]); }
});

it("checks bigint fields at the guest numeric ABI boundary", async () => {
  const fs = createMemoryFuseFileSystem();
  const entry = await resolveFusePath(fs, "/");
  try {
    const translator = new PythonStatTranslator();
    expect(translator.translate({ ...entry, attr: { ...entry.attr, size: 42n, mtimeNs: 1500000n } })).toMatchObject({ size: 42, mtimeMs: 1.5 });
    expect(() => translator.translate({ ...entry, attr: { ...entry.attr, size: 1n << 60n } })).toThrowError(expect.objectContaining({ code: "EFBIG" }));
  } finally { await entry.forget(); }
});

it.each([0, -1, NaN, -Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1])("rejects invalid identity limit %s", limit => {
  expect(() => new PythonStatTranslator(limit)).toThrowError(expect.objectContaining({ code: "EINVAL" }));
});
