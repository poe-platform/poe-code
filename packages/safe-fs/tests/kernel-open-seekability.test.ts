import { constants } from "node:os";
import { EventEmitter } from "node:events";
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fs, vol } from "memfs";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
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

type Reply = { errno?: number; fh?: bigint; nonseekable?: boolean; attr?: { ino: bigint }; bytes?: Uint8Array };
let receive: (event: NativeKernelEvent) => void;
let resolveReply: (reply: Reply) => void;
let id: bigint;
const request = (op: string, ino = 1n, fh?: bigint) => new Promise<Reply>(resolve => {
  resolveReply = resolve;
  receive({ op, id: ++id, ino, fh, name: new TextEncoder().encode("file"), offset: 0n, size: 10, flags: 0 } as NativeKernelEvent);
});

beforeEach(() => {
  id = 0n;
  vi.stubGlobal("process", Object.defineProperties(Object.create(process), {
    platform: { value: "linux" }, getuid: { value: () => 1000 }, getgid: { value: () => 1000 },
  }));
  vol.mkdirSync("/mount");
  const owner = new EventEmitter();
  vi.mocked(spawn).mockImplementation(() => {
    queueMicrotask(() => owner.emit("message", { ready: true, mountId: "1" }));
    return owner as never;
  });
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
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vol.reset(); });

it.each(["memory", "s3"].flatMap(kind => [false, true].map(wrapped => ({ kind, wrapped }))))(
  "$kind / wrapped $wrapped: reports the actual open handle capability without reading", async ({ kind, wrapped }) => {
    const client = new MockS3Client({ buckets: ["bucket"] });
    const base = kind === "s3" ? createS3FuseFileSystem({ transport: client, bucket: "bucket" }) : createMemoryFuseFileSystem();
    await writeFuseFile(base, "/file", new TextEncoder().encode("content"));
    const quota = createQuotaFuseFileSystem(base, { maxOpenFiles: 1 });
    const core = wrapped ? scopeFuseFileSystem(quota, () => {}, new AbortController().signal) : base;
    const info = vi.spyOn(core, "fileInfo"), read = vi.spyOn(base, "read");
    const collect = vi.spyOn(client, "getObject"), pull = vi.fn();
    const getStream = client.getObjectStream.bind(client);
    vi.spyOn(client, "getObjectStream").mockImplementation(async (...args) => {
      const response = await getStream(...args);
      return { ...response, Body: (async function* () { pull(); yield* response.Body; })() };
    });
    const mount = await mountFuseFileSystem(core, "/mount");
    try {
      const ino = (await request("lookup")).attr!.ino;
      const opened = await request("open", ino);
      expect(opened).toEqual({ fh: expect.any(BigInt), nonseekable: kind === "s3" });
      expect(info).toHaveBeenCalledTimes(1);
      expect(info.mock.calls[0]![2]?.signal).toBeInstanceOf(AbortSignal);
      expect(read).not.toHaveBeenCalled();
      expect(collect).not.toHaveBeenCalled();
      expect(pull).not.toHaveBeenCalled();
      expect((await request("read", ino, opened.fh)).bytes).toEqual(new TextEncoder().encode("content"));
      expect(await request("release", ino, opened.fh)).toEqual({});
      const dir = await request("opendir");
      expect(dir).toEqual({ fh: expect.any(BigInt) });
      expect(info).toHaveBeenCalledTimes(1);
      expect(await request("releasedir", 1n, dir.fh)).toEqual({});
    } finally { await mount.destroy(); await quota.destroy(); await base.destroy(); }
  },
);

it.each(["absent", "ENOTSUP", "EIO", "interrupt"])("fileInfo %s preserves open and cleanup semantics", async failure => {
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/file", new TextEncoder().encode("content"));
  const core = createQuotaFuseFileSystem(base, { maxOpenFiles: 1 });
  const original = core.fileInfo!;
  if (failure === "absent") delete core.fileInfo;
  else vi.spyOn(core, "fileInfo").mockImplementationOnce(async () => {
    if (failure === "interrupt") {
      receive({ op: "interrupt", id } as NativeKernelEvent);
      return { seekable: true };
    }
    throw new FsError(failure === "ENOTSUP" ? "ENOTSUP" : "EIO");
  });
  const release = vi.spyOn(core, "release");
  const mount = await mountFuseFileSystem(core, "/mount");
  try {
    const ino = (await request("lookup")).attr!.ino;
    const opened = await request("open", ino);
    if (failure === "absent" || failure === "ENOTSUP") {
      expect(opened).toEqual({ fh: expect.any(BigInt), nonseekable: false });
      expect(await request("release", ino, opened.fh)).toEqual({});
    } else {
      expect(opened).toEqual({ errno: failure === "EIO" ? constants.errno.EIO : constants.errno.EINTR });
      await setImmediate();
      expect(release).toHaveBeenCalledTimes(1);
      expect(await request("read", ino, 1n)).toEqual({ errno: constants.errno.EBADF });
    }
    core.fileInfo = original;
    const next = await request("open", ino);
    expect(next).toEqual({ fh: expect.any(BigInt), nonseekable: false });
    expect(await request("release", ino, next.fh)).toEqual({});
    expect(release).toHaveBeenCalledTimes(2);
  } finally { await mount.destroy(); await base.destroy(); }
  expect(release).toHaveBeenCalledTimes(2);
});
