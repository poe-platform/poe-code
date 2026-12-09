import { mkdirFusePath, writeFuseFile, symlinkFusePath } from '@poe-code/safe-fs/core';
import { Buffer } from "node:buffer";
import { expect, it, onTestFinished, vi } from "vitest";
import { createFsBridge, FsError, createMemoryFuseFileSystem, type FsBridgeCodec } from "../src/core.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";
import { run } from "@poe-code/safe-js/core";
import { makeFsModule } from "@poe-code/safe-js/modules/fs";

const codec: FsBridgeCodec = {
  isEncoding: Buffer.isEncoding,
  encode(text, encoding) {
    if (!Buffer.isEncoding(encoding)) throw new TypeError("Invalid encoding");
    return Buffer.from(text, encoding);
  },
  decode(bytes, encoding) {
    if (!Buffer.isEncoding(encoding)) throw new TypeError("Invalid encoding");
    return Buffer.from(bytes).toString(encoding);
  },
};
async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir/nested", { recursive: true });
  await writeFuseFile(fs, "/dir/note", Uint8Array.of(1));
  await writeFuseFile(fs, "/dir/nested/leaf", Uint8Array.of(2));
  await symlinkFusePath(fs, "nested", "/dir/link");
  const core = fs;
  onTestFinished(() => core.destroy());
  return { fs, core };
}

it.each(["portable", "node"])("%s bridge enumerates native directories recursively and balances ownership", async kind => {
  const { fs, core } = await fixture();
  const opened = vi.spyOn(core, "opendir"), released = vi.spyOn(core, "releasedir");
  const lookup = vi.spyOn(core, "lookup"), forget = vi.spyOn(core, "forget");
  const bridge = kind === "node" ? createNodeFsBridge((fs)) : createFsBridge((fs), { codec });
  expect((await bridge.readdir("/dir", { recursive: true })).sort()).toEqual(["link", "nested", "nested/leaf", "note"]);
  expect(opened).toHaveBeenCalledTimes(2);
  expect(released).toHaveBeenCalledTimes(2);
  expect(forget.mock.calls.reduce((total, args) => total + args[1], 0)).toBe(lookup.mock.calls.length);
});

it("SafeJS guest readdir uses the native directory core", async () => {
  const { fs } = await fixture();
  const result = await run('import {readdir} from "fs"; return (await readdir("/dir", {recursive:true})).sort();', { modules: { fs: makeFsModule({ adapter: fs }) } });
  expect(result).toMatchObject({ ok: true, returnValue: ["link", "nested", "nested/leaf", "note"] });
});

it("does not fall back on a native failure and retires the acquired directory", async () => {
  const { fs, core } = await fixture();
  const failure = new FsError("ENOTSUP");
  vi.spyOn(core, "readdir").mockRejectedValueOnce(failure);
  const released = vi.spyOn(core, "releasedir"), forget = vi.spyOn(core, "forget");
  await expect(createFsBridge((fs), { codec }).readdir("/dir")).rejects.toBe(failure);
  expect(released).toHaveBeenCalledOnce();
  expect(forget).toHaveBeenCalledOnce();
});

it("keeps arbitrary name bytes in binary and explicit encoding results and refuses lossy UTF-8", async () => {
  const { fs, core } = await fixture();
  const name = Uint8Array.of(0xff, 0x61);
  vi.spyOn(core, "readdir").mockResolvedValue({ entries: [{ name, type: "file", nextOffset: 1n }], eof: true });
  const bridge = createFsBridge((fs), { codec });
  const [binary] = await bridge.readdir("/dir", { encoding: "buffer" });
  expect(binary).toEqual(name);
  expect(binary).not.toBe(name);
  expect(await bridge.readdir("/dir", { encoding: "hex" })).toEqual(["ff61"]);
  await expect(bridge.readdir("/dir")).rejects.toMatchObject({ code: "ENOTSUP" });
  await expect(bridge.readdir("/dir", { withFileTypes: true })).rejects.toMatchObject({ code: "ENOTSUP" });
  expect((await bridge.readdir("/dir", { encoding: "buffer", withFileTypes: true }))[0]!.name).toEqual(name);
  vi.mocked(core.readdir).mockResolvedValue({ entries: [{ name, type: "directory", nextOffset: 1n }], eof: true });
  await expect(bridge.readdir("/dir", { encoding: "buffer", recursive: true })).rejects.toMatchObject({ code: "ENOTSUP" });
});

it("keeps a leading UTF-8 BOM in directory names", async () => {
  const { fs, core } = await fixture();
  vi.spyOn(core, "readdir").mockResolvedValue({ entries: [{ name: new TextEncoder().encode("\ufeffnote"), type: "file", nextOffset: 1n }], eof: true });
  expect(await createFsBridge((fs), { codec }).readdir("/dir")).toEqual(["\ufeffnote"]);
});

it("reports native character, FIFO and socket Dirents truthfully without descending into them", async () => {
  const { fs, core } = await fixture();
  const types = ["character", "fifo", "socket"] as const;
  vi.spyOn(core, "readdir").mockResolvedValue({ entries: types.map((type, index) => ({ name: new TextEncoder().encode(type), type, nextOffset: BigInt(index + 1) })), eof: true });
  const opened = vi.spyOn(core, "opendir");
  const entries = await createFsBridge((fs), { codec }).readdir("/dir", { recursive: true, withFileTypes: true });
  expect(opened).toHaveBeenCalledOnce();
  for (const entry of entries) {
    expect(entry.isFile()).toBe(false);
    expect(entry.isDirectory()).toBe(false);
    expect(entry.isSymbolicLink()).toBe(false);
    expect(entry.isBlockDevice()).toBe(false);
    expect(entry.isCharacterDevice()).toBe(entry.name === "character");
    expect(entry.isFIFO()).toBe(entry.name === "fifo");
    expect(entry.isSocket()).toBe(entry.name === "socket");
  }
});

it("preserves confinement before native enumeration", async () => {
  const { fs, core } = await fixture();
  await mkdirFusePath(fs, "/outside");
  await symlinkFusePath(fs, "/outside", "/dir/escape");
  const opened = vi.spyOn(core, "opendir");
  await expect(createFsBridge((fs), { codec, cwd: "/dir" }).readdir("/dir/escape")).rejects.toMatchObject({ code: "EACCES" });
  expect(opened).not.toHaveBeenCalled();
});

it("waits for an admitted native directory read before retiring on cancellation", async () => {
  const { fs, core } = await fixture();
  let entered!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  vi.spyOn(core, "readdir").mockImplementationOnce(async () => { entered(); await waiting; return { entries: [], eof: true }; });
  const released = vi.spyOn(core, "releasedir"), forget = vi.spyOn(core, "forget");
  const controller = new AbortController();
  const result = createFsBridge((fs), { codec, signal: controller.signal }).readdir("/dir");
  const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
  await started; controller.abort(); await rejected;
  expect(released).not.toHaveBeenCalled();
  finish();
  await vi.waitFor(() => expect(released).toHaveBeenCalledOnce());
  expect(forget).toHaveBeenCalledOnce();
});
