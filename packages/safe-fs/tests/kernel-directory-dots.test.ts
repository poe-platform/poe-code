import { EventEmitter } from "node:events";
import { constants } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { fs, vol } from "memfs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { writeFuseFile } from "../src/fs/fuse-runtime.js";
import type { NativeKernelEvent } from "../src/native/loader.js";

vi.mock("node:fs/promises", () => fs.promises);
vi.mock("node:child_process", () => ({ spawn: vi.fn() }));
vi.mock("node:net", () => ({ Socket: class extends EventEmitter { resume() {} end() {} } }));
vi.mock("#safe-fs-native-seek", () => ({
  kernelMountOwnerEntry: "file:///mount-owner.mjs", unmountOwnedKernelMount: vi.fn(),
}));
vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));
import { spawn } from "node:child_process";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { mountFuseFileSystem } from "../src/node/fuse.js";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vol.reset(); });

it.each(["memory", "scoped", "quota", "overlay-upper", "overlay-lower"])("%s: bounded dots preserve cookies, validation, rewind and release", async kind => {
  vi.stubGlobal("process", Object.defineProperties(Object.create(process), {
    platform: { value: "linux" }, getuid: { value: () => 1000 }, getgid: { value: () => 1000 },
  }));
  vol.mkdirSync("/mount");
  const owner = new EventEmitter();
  vi.mocked(spawn).mockImplementation(() => {
    queueMicrotask(() => owner.emit("message", { ready: true, mountId: "1" }));
    return owner as never;
  });
  let receive!: (event: NativeKernelEvent) => void;
  type Reply = { errno?: number; fh?: bigint; entries?: { name: Uint8Array; mode: number; offset: bigint }[] };
  let resolveReply!: (reply: Reply) => void;
  vi.mocked(loadNativeSeekBinding).mockResolvedValue({
    socketPair: () => [10, 11], closeDescriptor() {}, receiveDescriptor: () => 12,
    mount(_fd: number, callback: typeof receive) {
      receive = callback;
      queueMicrotask(() => receive({ op: "ready" } as NativeKernelEvent));
      return { stop() { owner.emit("exit", 0); }, reply(_id: bigint, reply: Reply) {
        resolveReply(reply);
        return { errno: 0, entries: reply.entries?.length ?? 0 };
      } };
    },
  } as never);
  let id = 0n, fh = 1n;
  const request = (op: string, offset = 0n, size = 4096) => new Promise<Reply>(resolve => {
    resolveReply = resolve;
    receive({ op, id: ++id, ino: 1n, fh, offset, size, flags: 0 } as NativeKernelEvent);
  });
  const memory = createMemoryFuseFileSystem(), empty = createMemoryFuseFileSystem();
  const core = kind === "scoped" ? scopeFuseFileSystem(memory, () => {}, new AbortController().signal)
    : kind === "quota" ? createQuotaFuseFileSystem(memory, { maxBytes: 1024 })
    : kind === "overlay-upper" ? createOverlayFuseFileSystem({ upper: memory, lower: empty })
    : kind === "overlay-lower" ? createOverlayFuseFileSystem({ upper: empty, lower: memory }) : memory;
  const readdir = core.readdir, high = 1n << 63n;
  const read = vi.spyOn(core, "readdir").mockImplementation(async (ino, dh, offset, maximum, options) => {
    const page = await readdir(ino, dh, offset === 0n ? 0n : offset - high, maximum, options);
    return { ...page, entries: page.entries.map(entry => ({ ...entry, nextOffset: entry.nextOffset + high })) };
  });
  const release = vi.spyOn(core, "releasedir");
  const mount = await mountFuseFileSystem(core, "/mount");
  const names = (reply: Reply) => reply.entries?.map(entry => [new TextDecoder().decode(entry.name), entry.offset]);
  try {
    expect((await request("opendir")).fh).toBe(1n);
    expect(names(await request("readdir", 0n, 32))).toEqual([[".", 1n]]);
    expect(names(await request("readdir", 1n, 32))).toEqual([["..", 2n]]);
    expect(names(await request("readdir", 2n))).toEqual([]);
    expect(names(await request("readdir", 0n))).toEqual([[".", 1n], ["..", 2n]]);
    expect(read.mock.calls.some(call => call[2] === 0n && call[3] === 0)).toBe(true);
    expect(await request("readdir", 0n, 31)).toEqual({ errno: constants.errno.EINVAL });
    expect(await request("readdir", 0n, 0)).toEqual({ errno: constants.errno.EINVAL });
    expect(await request("readdir", -1n)).toEqual({ errno: constants.errno.EINVAL });
    await request("releasedir");
    expect(release).toHaveBeenCalledTimes(1);
    expect(await request("readdir")).toEqual({ errno: constants.errno.EBADF });

    await writeFuseFile(core, "/file", new Uint8Array());
    // Reopen uses handle 2; the first handle's cookie state must not leak.
    fh = 2n;
    await request("opendir");
    expect(names(await request("readdir", 0n))).toEqual([[".", 1n], ["..", 2n]]);
    expect(names(await request("readdir", 2n))).toEqual([["file", 3n]]);
    expect((await request("readdir", 0n)).entries?.every(entry => entry.mode === 0o040000)).toBe(true);
    read.mockResolvedValueOnce({ entries: [], eof: true });
    expect(await request("readdir", 1n)).toEqual({ errno: constants.errno.EIO });
    expect(names(await request("readdir", 3n))).toEqual([]);
    expect(names(await request("readdir", 1n))).toEqual([["..", 2n]]);
    expect(names(await request("readdir", 2n))).toEqual([["file", 3n]]);
    read.mockRejectedValueOnce(Object.assign(new Error("invalidated"), { code: "EAGAIN" }));
    expect(await request("readdir", 0n)).toEqual({ errno: constants.errno.EAGAIN });
  } finally { await mount.destroy(); await memory.destroy(); await empty.destroy(); }
});
