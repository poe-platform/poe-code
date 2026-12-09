import { readFuseFile, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { Buffer } from "node:buffer";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createFsBridge, createMemoryFuseFileSystem, FsError } from "../src/core.js";
import type { FsBridgeCodec, FsBridgeOptions } from "../src/core.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";
import { FsError as NodeFsError, createMemoryFuseFileSystem as NodeMemory } from "../src/index.js";
import { exerciseBridge } from "./helpers/bridge-scenarios.js";

const nativeCodec: FsBridgeCodec = {
  isEncoding: Buffer.isEncoding,
  encode(text, encoding) {
    if (!Buffer.isEncoding(encoding)) throw new TypeError("Invalid encoding");
    return Buffer.from(text, encoding);
  },
  decode(bytes, encoding) {
    if (!Buffer.isEncoding(encoding)) throw new TypeError("Invalid encoding");
    return Buffer.from(bytes).toString(encoding);
  }
};

const spellings = ["ascii", "utf8", "utf-8", "utf16le", "utf-16le", "ucs2", "ucs-2", "base64", "base64url", "latin1", "binary", "hex"];

describe("shared bridge and native oracle", () => {
  it.each(["writeFile", "appendFile"] as const)("keeps %s error paths through native traversal", async operation => {
    const adapter = createMemoryFuseFileSystem();
    const bridge = createNodeFsBridge((adapter));
    onTestFinished(() => adapter.destroy());
    await expect(bridge[operation]("missing/file", "data")).rejects.toMatchObject({
      code: "ENOENT", syscall: "writeFile", path: "missing/file",
    });
  });

  it("uses canonical constructors across Node and core entries", () => {
    expect(NodeFsError).toBe(FsError);
    expect(NodeMemory).toBe(createMemoryFuseFileSystem);
  });

  it.each(spellings.flatMap(name => [name, name.toUpperCase()]))("retains native encoding %s", async encoding => {
    if (!Buffer.isEncoding(encoding)) throw new Error("Missing native encoding");
    const text = encoding.toLowerCase() === "hex" ? "00ff80f" : encoding.toLowerCase().startsWith("base64") ? "AAH-_w==" : "\ufeffAéĀ\ud800";
    const expected = Buffer.from(text, encoding);
    for (const node of [false, true]) {
      const adapter = createMemoryFuseFileSystem();
      const bridge = node ? createNodeFsBridge((adapter)) : createFsBridge((adapter), { codec: nativeCodec });
      await bridge.writeFile("/file", text, encoding);
      expect(await readFuseFile(adapter, "/file")).toEqual(new Uint8Array(expected));
      expect(await bridge.readFile("/file", encoding)).toBe(expected.toString(encoding));
    }
  });

  it.each([false, true])("exercises all 21 operations without another backend (node=%s)", async node => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/cwd");
    const bridge = node ? createNodeFsBridge((adapter), { cwd: "/cwd" }) : createFsBridge((adapter), { codec: nativeCodec, cwd: "/cwd" });
    expect(new Set(await exerciseBridge(bridge)).size).toBe(21);
    expect(Buffer.from(await readFuseFile(adapter, "/cwd/work/file")).toString()).toBe("one");
    const stat = await bridge.stat("work/file");
    expect(stat.atime).toBeInstanceOf(Date);
    expect(stat.blocks).toBe(1);
    expect(stat.isSocket()).toBe(false);
  });

  it.each([false, true])("owns binary results and raw view writes (node=%s)", async node => {
    const adapter = createMemoryFuseFileSystem();
    const retained = new Uint8Array([1, 128, 255]);
    await writeFuseFile(adapter, "/file", retained);
    const core = adapter;
    onTestFinished(() => core.destroy());
    vi.spyOn(core, "read").mockResolvedValueOnce(retained);
    const bridge = node ? createNodeFsBridge((adapter)) : createFsBridge((adapter), { codec: nativeCodec });
    const bytes = await bridge.readFile("/file");
    expect(Buffer.isBuffer(bytes)).toBe(node);
    expect(bytes).not.toBe(retained);
    retained.fill(4);
    expect(Array.from(bytes)).toEqual([1, 128, 255]);
    bytes.fill(5);
    expect(Array.from(retained)).toEqual([4, 4, 4]);
    let captured: Uint8Array | undefined;
    core.write = async (_ino, _fh, _offset, input) => { captured = input; return input.length; };
    const source = new Uint8Array([9, 1, 128, 255, 8]);
    const pending = bridge.writeFile("/view", new DataView(source.buffer, 1, 3));
    source.fill(0);
    await pending;
    expect(Array.from(captured!)).toEqual([1, 128, 255]);
    const words = new Uint16Array([0x1234, 0xabcd]);
    await bridge.writeFile("/words", words);
    expect(Array.from(captured!)).toEqual(Array.from(new Uint8Array(words.buffer)));
  });

  it("preserves native Buffer/URL paths without widening portable paths", async () => {
    const adapter = createMemoryFuseFileSystem();
    const node = createNodeFsBridge((adapter));
    await node.writeFile(Buffer.from("/buffer"), "buffer");
    await node.writeFile(new URL("file:///url"), "url");
    const portable = createFsBridge((adapter), { codec: nativeCodec });
    await expect(portable.readFile(Buffer.from("/buffer"))).rejects.toBeInstanceOf(TypeError);
    await expect(portable.readFile(new URL("file:///url"))).rejects.toBeInstanceOf(TypeError);
    expect(await node.readFile("/url", "utf8")).toBe("url");
  });

  it("requires a codec, with no ambient default", () => {
    const adapter = createMemoryFuseFileSystem();
    for (const options of [undefined, {}, { codec: {} }]) {
      expect(() => createFsBridge((adapter), options as FsBridgeOptions)).toThrow(TypeError);
    }
  });

  it("owns encoded bytes before asynchronous adapter effects", async () => {
    const retained = new Uint8Array([1, 2, 3]);
    const adapter = createMemoryFuseFileSystem();
    const bridge = createFsBridge((adapter), { codec: { ...nativeCodec, encode: () => retained } });
    const pending = bridge.writeFile("/file", "text");
    retained.fill(0);
    await pending;
    expect(Array.from(await readFuseFile(adapter, "/file"))).toEqual([1, 2, 3]);
  });

  it.each([false, true])("retains guards, optional backend refusal and pre-abort (node=%s)", async node => {
    const adapter = createMemoryFuseFileSystem();
    const create = (cwd: string) => node ? createNodeFsBridge((adapter), { cwd }) : createFsBridge((adapter), { cwd, codec: nativeCodec });
    expect(() => create("relative")).toThrow("cwd must be an absolute virtual path");
    expect(() => create("/bad\0path")).toThrow("cwd must be an absolute virtual path");
    const bridge = create("/");
    await expect(bridge.stat("/", { bigint: true })).rejects.toMatchObject({ code: "ENOTSUP" });
    await expect(bridge.readFile("/", "buffer" as BufferEncoding)).rejects.toThrow("Invalid read encoding");
    await expect(bridge.cp("/", "/copy", { dereference: true })).rejects.toMatchObject({ code: "ENOTSUP" });
    const controller = new AbortController();
    controller.abort("original");
    const calls = vi.spyOn(adapter, "lookup");
    await expect(bridge.readFile("/file", { signal: controller.signal })).rejects.toMatchObject({ code: "ABORT_ERR" });
    expect(calls).not.toHaveBeenCalled();
    await writeFuseFile(adapter, "/a", new Uint8Array());
    const missing = { ...adapter };
    delete missing.link;
    delete missing.setattr;
    missing.readlink = async () => { throw new FsError("ENOTSUP"); };
    const limited = node ? createNodeFsBridge(missing) : createFsBridge(missing, { codec: nativeCodec });
    for (const pending of [limited.link("/a", "/b"), limited.readlink("/a"), limited.chmod("/a", 0o600), limited.utimes("/a", 1, 2), limited.truncate("/a")]) {
      await expect(pending).rejects.toMatchObject({ code: "ENOTSUP" });
    }
  });

  it("refuses unsupported codecs before adapter calls, including name conversion", async () => {
    const adapter = createMemoryFuseFileSystem();
    const calls = [vi.spyOn(adapter, "lookup"), vi.spyOn(adapter, "write"), vi.spyOn(adapter, "readdir"), vi.spyOn(adapter, "mkdir")];
    const codec: FsBridgeCodec = { ...nativeCodec, isEncoding: name => name === "hex" };
    const bridge = createFsBridge((adapter), { codec });
    for (const operation of [
      () => bridge.readFile("/file", "utf8"),
      () => bridge.writeFile("/file", "data"),
      () => bridge.readdir("/", "hex"),
      () => bridge.realpath("/", "hex"),
      () => bridge.mkdtemp("prefix", "hex")
    ]) await expect(operation()).rejects.toThrow("Invalid encoding");
    for (const call of calls) expect(call).not.toHaveBeenCalled();
  });

  it("preserves codec receivers and annotates native errors with the public read path", async () => {
    const codec: FsBridgeCodec = {
      isEncoding(name) { expect(this).toBe(codec); return Buffer.isEncoding(name); },
      encode(text, encoding) { expect(this).toBe(codec); return nativeCodec.encode(text, encoding); },
      decode(bytes, encoding) { expect(this).toBe(codec); return nativeCodec.decode(bytes, encoding); }
    };
    const adapter = createMemoryFuseFileSystem();
    const bridge = createFsBridge((adapter), { codec });
    await bridge.writeFile("/file", "data");
    expect(await bridge.readFile("/file", "utf8")).toBe("data");
    const failure = new FsError("EIO");
    onTestFinished(() => adapter.destroy());
    vi.spyOn(adapter, "read").mockRejectedValue(failure);
    await expect(bridge.readFile("/file", "utf8")).rejects.toMatchObject({code: "EIO", syscall: "readFile", path: "/file", cause: failure});
  });

  it.each([false, true])("confines cwd resolution and link creation (node=%s)", async node => {
    const adapter = createMemoryFuseFileSystem();
    await mkdirFusePath(adapter, "/cwd");
    const bridge = node ? createNodeFsBridge((adapter), { cwd: "/cwd" }) : createFsBridge((adapter), { codec: nativeCodec, cwd: "/cwd" });
    await expect(bridge.writeFile("../outside", "denied")).rejects.toMatchObject({ code: "EACCES" });
    await expect(readFuseFile(adapter, "/outside")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(bridge.symlink("../outside", "escape")).rejects.toMatchObject({ code: "EACCES" });
    await bridge.writeFile("file", "inside");
    await bridge.symlink("file", "link");
    expect(await bridge.readlink("link")).toBe("file");
    await expect(bridge.cp("/cwd", "/cwd/nested", { recursive: true })).rejects.toMatchObject({ code: "EINVAL" });
    await expect(bridge.readFile("bad\0path", "utf8")).rejects.toBeInstanceOf(TypeError);
    await expect(bridge.readFile("", "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([false, true])("cleans borrowed cancellation and retains ABORT_ERR mapping (node=%s)", async node => {
    const adapter = createMemoryFuseFileSystem();
    await writeFuseFile(adapter, "/file", new TextEncoder().encode("contents"));
    const core = adapter;
    onTestFinished(() => core.destroy());
    let fail!: (error: unknown) => void, enter!: () => void, retired!: () => void;
    const entered = new Promise<void>(resolve => {enter = resolve;});
    const done = new Promise<void>(resolve => {retired = resolve;});
    vi.spyOn(core, "read").mockImplementation(() => new Promise((_resolve, reject) => {fail = reject; enter();}));
    const release = vi.spyOn(core, "release");
    const forget = core.forget.bind(core);
    vi.spyOn(core, "forget").mockImplementation(async (...args) => {await forget(...args); retired();});
    const host = new AbortController();
    const call = new AbortController();
    const added = vi.spyOn(host.signal, "addEventListener");
    const removed = vi.spyOn(host.signal, "removeEventListener");
    const bridge = node ? createNodeFsBridge((adapter), { signal: host.signal }) : createFsBridge((adapter), { codec: nativeCodec, signal: host.signal });
    const pending = bridge.readFile("/file", { encoding: "utf8", signal: call.signal });
    await entered;
    const reason = { borrowed: true };
    host.abort(reason);
    await expect(pending).rejects.toMatchObject({ name: "AbortError", code: "ABORT_ERR" });
    expect(host.signal.reason).toBe(reason);
    expect(call.signal.aborted).toBe(false);
    expect(removed.mock.calls.length).toBe(added.mock.calls.length);
    expect(release).not.toHaveBeenCalled();
    fail(new Error("late backend rejection"));
    await done;
    expect(release).toHaveBeenCalledOnce();
    expect(core.forget).toHaveBeenCalledOnce();
    added.mockRestore();
    removed.mockRestore();
  });
});
