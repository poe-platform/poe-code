import { constants } from "node:os";
import { EventEmitter } from "node:events";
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
))("$kind quota $limit / distinct $distinct: closes return reader capacity before FORGET", async ({ kind, limit, distinct }) => {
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
    let resolveReply!: (reply: Reply) => void;
    vi.mocked(loadNativeSeekBinding).mockResolvedValue({
      socketPair: () => [10, 11], closeDescriptor() {}, receiveDescriptor: () => 12,
      mount(_fd: number, callback: typeof receive) {
        receive = callback;
        queueMicrotask(() => receive({ op: "ready" } as NativeKernelEvent));
        return { stop() { owner.emit("exit", 0); }, reply(_id: bigint, reply: Reply) {
          resolveReply(reply);
          return { errno: 0, entries: 0 };
        } };
      },
    } as never);
    let id = 0n;
    const request = (op: string, ino = 1n, fh?: bigint, name = "f") => new Promise<Reply>(resolve => {
      resolveReply = resolve;
      receive({ op, id: ++id, ino, fh, name: new TextEncoder().encode(name), offset: 0n, size: 10, flags: 0 } as NativeKernelEvent);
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
