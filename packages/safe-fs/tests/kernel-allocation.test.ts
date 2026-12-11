import { EventEmitter } from "node:events";
import { constants } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { fs, vol } from "memfs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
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

it("kernel allocation rounds partial blocks and preserves explicit allocation and overflow bounds", async () => {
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
  type Reply = { errno?: number; attr?: { size: bigint; blocks: bigint } };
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
  const core = createMemoryFuseFileSystem();
  const getattr = core.getattr;
  const metadata = vi.spyOn(core, "getattr");
  const mount = await mountFuseFileSystem(core, "/mount");
  let id = 0n;
  const request = () => new Promise<Reply>(resolve => {
    resolveReply = resolve;
    receive({ op: "getattr", id: ++id, ino: 1n } as NativeKernelEvent);
  });
  try {
    const { allocatedBytes: ignoredAllocatedBytes, ...attr } = await getattr(core.root);
    for (const [size, blocks] of [[0n, 0n], [1n, 1n], [511n, 1n], [512n, 1n], [513n, 2n], [4095n, 8n], [4096n, 8n], [4097n, 9n]] as const) {
      for (const allocatedBytes of [undefined, size]) {
        metadata.mockResolvedValue({ ...attr, type: "file", size, ...(allocatedBytes === undefined ? {} : { allocatedBytes }) });
        expect((await request()).attr).toMatchObject({ size, blocks });
      }
    }
    const maximum = (1n << 63n) - 1n;
    for (const [allocatedBytes, blocks] of [[0n, 0n], [512n, 1n], [4096n, 8n], [maximum * 512n, maximum]] as const) {
      metadata.mockResolvedValue({ ...attr, type: "file", size: 65537n, allocatedBytes });
      expect((await request()).attr).toMatchObject({ size: 65537n, blocks });
    }
    for (const allocatedBytes of [-1n, -512n, maximum * 512n + 1n, (maximum + 1n) * 512n]) {
      metadata.mockResolvedValue({ ...attr, type: "file", size: 1n, allocatedBytes });
      expect(await request()).toEqual({ errno: constants.errno.EOVERFLOW });
    }
    metadata.mockResolvedValue({ ...attr, size: maximum + 1n, allocatedBytes: 0n });
    expect(await request()).toEqual({ errno: constants.errno.EOVERFLOW });
  } finally { await mount.destroy(); }
});
