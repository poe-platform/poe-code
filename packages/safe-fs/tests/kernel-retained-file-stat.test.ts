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

it.each(["memory", "scoped", "quota", "overlay-upper", "overlay-lower", "scoped-overlay-lower", "quota-overlay-lower", "nested-overlay-lower"]
  .flatMap(kind => ["readers", "lookup-only", "lookup-only-unreadable"].map(lifetime => ({ kind, lifetime }))))(
  "$kind / $lifetime: kernel metadata follows retained bytes across truncate and fresh opens", async ({ kind, lifetime }) => {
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
    const request = (op: string, ino = 1n, fh?: bigint) => new Promise<Reply>(resolve => {
      resolveReply = resolve;
      receive({ op, id: ++id, ino, fh, name: new TextEncoder().encode("f"), offset: 0n, size: 10, flags: 0 } as NativeKernelEvent);
    });
    const memory = createMemoryFuseFileSystem(), empty = createMemoryFuseFileSystem();
    await createNodeFsBridge(memory).writeFile("/f", "abc");
    let core = kind.includes("overlay")
      ? createOverlayFuseFileSystem(kind.endsWith("lower") ? { upper: empty, lower: memory } : { upper: memory, lower: empty })
      : memory;
    if (kind.startsWith("scoped")) core = scopeFuseFileSystem(core, () => {}, new AbortController().signal);
    if (kind.startsWith("quota")) core = createQuotaFuseFileSystem(core, { maxBytes: 1024 });
    const mutation = core;
    const outerUpper = kind.startsWith("nested") ? createMemoryFuseFileSystem() : undefined;
    if (outerUpper) core = createOverlayFuseFileSystem({ upper: outerUpper, lower: core });
    const copyUp = kind.endsWith("lower"), retainedSize = copyUp ? 3n : 0n;
    const open = vi.spyOn(core, "open"), release = vi.spyOn(core, "release");
    const mount = await mountFuseFileSystem(core, "/mount");
    try {
      if (lifetime !== "readers") {
        if (lifetime === "lookup-only-unreadable") await createNodeFsBridge(memory).chmod("/f", 0o200);
        const old = (await request("lookup")).attr!.ino;
        expect(open).not.toHaveBeenCalled();
        if (lifetime === "lookup-only-unreadable") await createNodeFsBridge(memory).chmod("/f", 0o600);
        await createNodeFsBridge(mutation).truncate("/f", 0);
        if (lifetime === "lookup-only-unreadable") await createNodeFsBridge(memory).chmod("/f", 0o200);
        expect((await request("getattr", old)).attr?.size).toBe(retainedSize);
        const fresh = (await request("lookup")).attr!;
        expect(fresh.size).toBe(0n);
        expect(fresh.ino === old).toBe(!copyUp);
        await createNodeFsBridge(memory).truncate("/f", 2);
        expect((await request("getattr", old)).attr?.size).toBe(2n);
        expect((await request("getattr", fresh.ino)).attr?.size).toBe(copyUp ? 0n : 2n);
        const forget = vi.spyOn(core, "forget");
        receive({ op: "forget", id: ++id, ino: old, count: copyUp ? 1n : 2n } as NativeKernelEvent);
        await new Promise(resolve => setImmediate(resolve));
        expect(forget).toHaveBeenCalledTimes(1);
        expect((await request("getattr", old)).errno).toBeDefined();
        return;
      }
      const old = (await request("lookup")).attr!.ino;
      const first = (await request("open", old)).fh!;
      const firstToken = await open.mock.results.at(-1)!.value;
      const second = (await request("open", old)).fh!;
      const secondToken = await open.mock.results.at(-1)!.value;
      await createNodeFsBridge(mutation).truncate("/f", 0);
      // Linux fstat may omit FUSE_GETATTR_FH, even before another path lookup.
      expect((await request("getattr", old)).attr?.size).toBe(retainedSize);
      expect((await request("getattr", old, first)).attr?.size).toBe(retainedSize);
      expect((await request("read", old, first)).bytes).toEqual(new TextEncoder().encode(copyUp ? "abc" : ""));
      const fresh = (await request("lookup")).attr!;
      expect(fresh.size).toBe(0n);
      expect(fresh.ino === old).toBe(!copyUp);
      const current = (await request("open", fresh.ino)).fh!;
      expect((await request("getattr", fresh.ino)).attr?.size).toBe(0n);
      expect((await request("read", fresh.ino, current)).bytes).toEqual(new Uint8Array());
      expect((await request("getattr", old)).attr?.size).toBe(retainedSize);
      expect(await request("release", old, first)).toEqual({});
      expect(release.mock.calls.filter(([, token]) => token === firstToken)).toHaveLength(1);
      expect((await request("getattr", old)).attr?.size).toBe(retainedSize);
      expect((await request("read", old, second)).bytes).toEqual(new TextEncoder().encode(copyUp ? "abc" : ""));
      expect(await request("release", old, second)).toEqual({});
      expect(release.mock.calls.filter(([, token]) => token === secondToken)).toHaveLength(1);
      // O_PATH can keep the lookup alive after every data reader has closed.
      expect((await request("getattr", old)).attr?.size).toBe(retainedSize);
      if (copyUp) {
        await createNodeFsBridge(memory).truncate("/f", 2);
        expect((await request("getattr", old)).attr?.size).toBe(2n);
        expect((await request("getattr", fresh.ino)).attr?.size).toBe(0n);
        receive({ op: "forget", id: ++id, ino: old, count: 1n } as NativeKernelEvent);
        await new Promise(resolve => setImmediate(resolve));
        expect(release.mock.calls.filter(([, token]) => token === firstToken)).toHaveLength(1);
        expect((await request("getattr", old)).errno).toBeDefined();
      }
      expect((await request("lookup")).attr?.ino).toBe(fresh.ino);
      expect(await request("release", fresh.ino, current)).toEqual({});
    } finally { await mount.destroy(); await memory.destroy(); await empty.destroy(); await outerUpper?.destroy(); }
  },
);
