import { constants } from "node:os";
import { EventEmitter } from "node:events";
import { setImmediate } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { fs, vol } from "memfs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";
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

it.each(["memory", "overlay-upper", "overlay-lower"].flatMap(kind =>
  [1, 4].flatMap(limit => [false, true].map(distinct => ({ kind, limit, distinct }))),
))("$kind quota $limit / distinct $distinct: opens wait for asynchronous closes and recover capacity before FORGET", async ({ kind, limit, distinct }) => {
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
    type Reply = { errno?: number; fh?: bigint; attr?: { ino: bigint; size: bigint }; bytes?: Uint8Array };
    const replies = new Map<bigint, (reply: Reply) => void>();
    vi.mocked(loadNativeSeekBinding).mockResolvedValue({
      socketPair: () => [10, 11], closeDescriptor() {}, receiveDescriptor: () => 12,
      mount(_fd: number, callback: typeof receive) {
        receive = callback;
        queueMicrotask(() => receive({ op: "ready" } as NativeKernelEvent));
        return { stop() { owner.emit("exit", 0); }, reply(id: bigint, reply: Reply) {
          replies.get(id)!(reply);
          replies.delete(id);
          return { errno: 0, entries: 0 };
        } };
      },
    } as never);
    let id = 0n;
    const request = (op: string, ino = 1n, fh?: bigint, name = "f") => new Promise<Reply>(resolve => {
      replies.set(++id, resolve);
      receive({ op, id, ino, fh, name: new TextEncoder().encode(name), offset: 0n, size: 10, flags: 0 } as NativeKernelEvent);
    });
    const memory = createMemoryFuseFileSystem(), empty = createMemoryFuseFileSystem();
    for (let i = 0; i < 6; i++) await createNodeFsBridge(memory).writeFile("/f" + i, "abc");
    const base = kind === "overlay-upper" ? createOverlayFuseFileSystem({ upper: memory, lower: empty })
      : kind === "overlay-lower" ? createOverlayFuseFileSystem({ upper: empty, lower: memory }) : memory;
    const quota = createQuotaFuseFileSystem(base, { maxOpenFiles: limit });
    const core = scopeFuseFileSystem(quota, () => {}, new AbortController().signal);
    const release = vi.spyOn(core, "release");
    const mount = await mountFuseFileSystem(core, "/mount");
    try {
      for (let i = 0; i < 6; i++) {
        const ino = (await request("lookup", 1n, undefined, "f" + (distinct ? i : 0))).attr!.ino;
        const opened = await request("open", ino);
        expect(opened.errno).toBeUndefined();
        expect(opened.fh).toBeDefined();
        expect((await request("read", ino, opened.fh)).bytes).toEqual(new TextEncoder().encode("abc"));
        expect(await request("release", ino, opened.fh)).toEqual({});
        // The kernel may retain every lookup indefinitely after close.
        expect((await request("getattr", ino)).attr?.size).toBe(3n);
      }
      expect(release).toHaveBeenCalledTimes(6);
      const closingInode = (await request("lookup", 1n, undefined, "f0")).attr!.ino;
      const nextInode = (await request("lookup", 1n, undefined, distinct ? "f1" : "f0")).attr!.ino;
      const closingFile = await request("open", closingInode);
      const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
      const backingRelease = base.release;
      vi.spyOn(base, "release").mockImplementationOnce(async (...args) => {
        started.resolve();
        await finish.promise;
        await backingRelease(...args);
      });
      const open = vi.spyOn(core, "open");
      const closing = request("release", closingInode, closingFile.fh);
      await started.promise;
      const opening = request("open", nextInode);
      const interrupted = request("open", nextInode);
      receive({ op: "interrupt", id } as NativeKernelEvent);
      try {
        // Let ready requests run while the backing release is explicitly held.
        await setImmediate();
        expect(open).not.toHaveBeenCalled();
        expect(await request("read", closingInode, closingFile.fh)).toEqual({ errno: constants.errno.EBADF });
        expect((await request("getattr", nextInode)).attr?.size).toBe(3n);
      } finally { finish.resolve(); }
      expect(await closing).toEqual({});
      expect(await interrupted).toEqual({ errno: constants.errno.EINTR });
      const afterRelease = await opening;
      expect(afterRelease.errno).toBeUndefined();
      expect((await request("read", nextInode, afterRelease.fh)).bytes).toEqual(new TextEncoder().encode("abc"));
      expect(await request("release", nextInode, afterRelease.fh)).toEqual({});
      const ino = (await request("lookup", 1n, undefined, "f0")).attr!.ino;
      const held: bigint[] = [];
      for (let i = 0; i < limit; i++) {
        const opened = await request("open", ino);
        expect(opened.errno).toBeUndefined();
        held.push(opened.fh!);
      }
      expect(await request("open", ino)).toEqual({ errno: constants.errno.EMFILE });
      expect(await request("release", ino, held.pop())).toEqual({});
      const replacement = await request("open", ino);
      expect(replacement.errno).toBeUndefined();
      held.push(replacement.fh!);
      for (const fh of held) expect(await request("release", ino, fh)).toEqual({});
    } finally { await mount.destroy(); await quota.destroy(); await base.destroy(); await memory.destroy(); await empty.destroy(); }
});
