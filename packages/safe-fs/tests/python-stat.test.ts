import { writeFuseFile } from "../src/fs/fuse-runtime.js";
import { expect, it } from "vitest";
import { PythonStatTranslator } from "../src/python/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";

it("translates canonical metadata without a retained lookup and rejects missing identity", async () => {
  const fs=createMemoryFuseFileSystem();
  const entry=await resolveFusePath(fs,"/");
  const translator=new PythonStatTranslator();
  try {
    expect(translator.translate({attr:entry.attr})).toEqual(translator.translate(entry));
    for(const missing of ["identityDomain","ino"] as const){
      const attr={...entry.attr};delete attr[missing];
      expect(()=>translator.translate({attr})).toThrowError(expect.objectContaining({code:"EIO"}));
    }
  } finally {await entry.forget();await fs.destroy();}
});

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

it("serializes exact timestamp nanoseconds alongside numeric milliseconds", async () => {
  const fs = createMemoryFuseFileSystem();
  const entry = await resolveFusePath(fs, "/");
  try {
    const translator = new PythonStatTranslator();
    const value = translator.translate({ ...entry, attr: { ...entry.attr,
      atimeNs: 1700000200123000000n, mtimeNs: 1700000300987654321n, ctimeNs: -123456789n,
    } });
    expect(JSON.parse(JSON.stringify(value))).toMatchObject({
      atimeNs: "1700000200123000000", mtimeNs: "1700000300987654321", ctimeNs: "-123456789",
      atimeMs: 1700000200123, ctimeMs: -123.456789,
    });
    expect(typeof value.mtimeMs).toBe("number");
  } finally { await entry.forget(); await fs.destroy(); }
});

it("keeps device metadata stable across forgotten lookups and distinguishes backing devices", async () => {
  const memory = createMemoryFuseFileSystem(), fs = createDeviceFuseFileSystem(memory);
  await writeFuseFile(memory, "/file", new Uint8Array());
  const translator = new PythonStatTranslator();
  try {
    const first = await resolveFusePath(fs, "/dev/null");
    const before = translator.translate(first); await first.forget();
    const next = await resolveFusePath(fs, "/dev/null", { followFinal: false });
    expect(translator.translate(next)).toEqual(before); await next.forget();
    const regular = await resolveFusePath(fs, "/file");
    expect(translator.translate(regular).dev).not.toBe(before.dev); await regular.forget();
  } finally { await fs.destroy(); await memory.destroy(); }
});

it.each([0, -1, NaN, -Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1])("rejects invalid identity limit %s", limit => {
  expect(() => new PythonStatTranslator(limit)).toThrowError(expect.objectContaining({ code: "EINVAL" }));
});

it("preserves supplied device numbers in the pinned wasm32 musl encoding", async () => {
  const fs = createMemoryFuseFileSystem();
  const entry = await resolveFusePath(fs, "/");
  const translator = new PythonStatTranslator();
  try {
    for (const [major, minor, rdev] of [[1n, 3n, 259], [1n, 257n, 1048833], [4095n, 1048575n, 0xffffffff]] as const) {
      expect(translator.translate({ ...entry, attr: { ...entry.attr, type: "character", rdevMajor: major, rdevMinor: minor } })).toHaveProperty("rdev", rdev);
    }
    expect(translator.translate({ ...entry, attr: { ...entry.attr, type: "character" } })).not.toHaveProperty("rdev");
    for (const [major, minor] of [[4096n, 0n], [0n, 1048576n], [-1n, 0n], [0n, -1n]] as const) {
      expect(() => translator.translate({ ...entry, attr: { ...entry.attr, type: "character", rdevMajor: major, rdevMinor: minor } })).toThrowError(expect.objectContaining({ code: "EFBIG" }));
    }
  } finally { await entry.forget(); await fs.destroy(); }
});
