import { expect, it } from "vitest";
import { objectPublicationFixture as fixture, createObjectPublicationTestStore } from "./helpers/object-publication.js";
import { createObjectFilePublicationConformanceCases } from "../src/testing/object-publication.js";
import { openFuseFile, readFuseFile, writeFuseFile, statFusePath } from "../src/fs/fuse-runtime.js";
import { removeFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { PythonFileSystem } from "../src/python/index.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { FsError } from "../src/contracts/errors.js";
import type { ObjectPublicationVersion } from "../src/fs/object-publication/fuse.js";
import { Shell } from "../../safe-bash/src/shell/shell.js";
import { createArchiveCommands } from "../../safe-bash/src/commands/archive/index.js";
const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder().decode(data);

for (const conformance of createObjectFilePublicationConformanceCases({ async createFixture() {
  const { store, events } = await createObjectPublicationTestStore();
  return { store, dispose() { expect(events.released).toBe(events.acquired); } };
} })) it(conformance.name, conformance.run);

it("supports Python reads over a native object backend", async () => {
  const fs = createS3FuseFileSystem({ bucket: "objects", transport: new MockS3Client({ buckets: ["objects"] }) });
  await writeFuseFile(fs, "/input.txt", bytes("canonical input"));
  const service = new PythonFileSystem(fs, { cwd: "/" });
  try {
    const descriptor = await service.dispatch({ op: "open", args: ["/input.txt", 0] });
    expect(text(await service.dispatch({ op: "read", args: [descriptor, 15, 0] }) as Uint8Array)).toBe("canonical input");
  } finally { await service.close(); await fs.destroy(); }
});

it("keeps Python null descriptors outside the object publication store", async () => {
  const { fs, events, namespace } = await fixture();
  const devices = createDeviceFuseFileSystem(fs), service = new PythonFileSystem(devices, { cwd: "/" });
  try {
    for (const flags of [0, 1 | 64 | 512, 1 | 64 | 1024, 2]) {
      const id = await service.dispatch({ op: "open", args: ["/dev/null", flags] });
      expect(await service.dispatch({ op: "fstat", args: [id] })).toMatchObject({ attr: { type: "character", size: 0n } });
      if ((flags & 3) !== 0) expect(await service.dispatch({ op: "write", args: [id, Uint8Array.of(0, 255, 42), null] })).toBe(3);
      if ((flags & 3) !== 1) expect(await service.dispatch({ op: "read", args: [id, 3, null] })).toEqual(new Uint8Array());
      await service.dispatch({ op: "close", args: [id] });
    }
    expect(events.acquired).toBe(0); expect(events.publications).toBe(0);
    const file = await openFuseFile(devices, "/file", { flag: "r", access: "write" });
    expect(await devices.fileInfo!(file.ino, file.fh)).toMatchObject({ publication: "conditional" });
    await devices.write!(file.ino, file.fh, 0n, bytes("next"));
    expect(text(await readFuseFile(namespace, "/file"))).toBe("original");
    await file.release();
    expect(text(await readFuseFile(namespace, "/file"))).toBe("nextinal");
  } finally { await service.close(); await devices.destroy(); }
});

it("pins old reads and publishes private changes on sync and release", async () => {
  const { fs, namespace } = await fixture();
  const reader = await openFuseFile(fs, "/file", { flag: "r" });
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  await fs.write!(writer.ino, writer.fh, 0n, bytes("NEW"));
  expect(text(await readFuseFile(namespace, "/file"))).toBe("original");
  await fs.fsync!(writer.ino, writer.fh, false);
  expect(text(await readFuseFile(namespace, "/file"))).toBe("NEWginal");
  expect(text(await fs.read(reader.ino, reader.fh, 0n, 8))).toBe("original");
  await fs.setattr!(writer.ino, { size: 4n }, writer.fh);
  await writer.release(); await reader.release();
  expect(text(await readFuseFile(namespace, "/file"))).toBe("NEWg");
});

it("rejects conflicting writers without replacing the acknowledged publication", async () => {
  const { fs, namespace } = await fixture(false, 8);
  const first = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  const second = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  await fs.write!(first.ino, first.fh, 0n, bytes("one!"));
  await fs.write!(second.ino, second.fh, 0n, bytes("two!"));
  await first.release();
  await expect(second.release()).rejects.toMatchObject({ code: "EAGAIN" });
  expect(text(await readFuseFile(namespace, "/file"))).toBe("one!inal");
});

it("bounds aggregate dirty pages and restores capacity after retirement", async () => {
  const { fs, namespace } = await fixture(false, 8);
  await writeFuseFile(namespace, "/first", new Uint8Array(12));
  await writeFuseFile(namespace, "/second", new Uint8Array(12));
  const first = await openFuseFile(fs, "/first", { flag: "r", access: "write" });
  const second = await openFuseFile(fs, "/second", { flag: "r", access: "write" });
  await fs.write!(first.ino, first.fh, 0n, Uint8Array.of(1));
  await fs.write!(second.ino, second.fh, 0n, Uint8Array.of(2));
  await expect(fs.write!(first.ino, first.fh, 8n, Uint8Array.of(3))).rejects.toMatchObject({ code: "ENOSPC" });
  await second.release();
  await fs.write!(first.ino, first.fh, 8n, Uint8Array.of(3)); await first.release();
  expect(await readFuseFile(namespace, "/first")).toEqual(Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0));
});

it("adopts a committed receipt before reporting cancellation and releases all leases", async () => {
  const controller = new AbortController(), reason = new Error("cancelled publication");
  const { fs, namespace, events } = await fixture(false, 4, store => {
    const publish = store.publishVersion!;
    store.publishVersion = async (...args) => { const receipt = await publish(...args); controller.abort(reason); return receipt; };
  });
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  await fs.write!(writer.ino, writer.fh, 0n, bytes("NEW!"));
  await expect(fs.flush!(writer.ino, writer.fh, { signal: controller.signal })).rejects.toBe(reason);
  await writer.release();
  expect(text(await readFuseFile(namespace, "/file"))).toBe("NEW!inal");
  expect(events.released).toBe(events.acquired);
});

it("creates exclusively, appends to captured contents, and zero-fills regrowth", async () => {
  const { fs, namespace } = await fixture(false, 8);
  const created = await openFuseFile(fs, "/new", { flag: "wx", access: "readwrite" });
  await expect(openFuseFile(fs, "/new", { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
  await fs.write!(created.ino, created.fh, 0n, Uint8Array.of(1, 2, 3, 4, 5, 6));
  await fs.flush!(created.ino, created.fh);
  await fs.setattr!(created.ino, { size: 2n }, created.fh);
  await fs.setattr!(created.ino, { size: 6n }, created.fh);
  expect(await fs.read(created.ino, created.fh, 0n, 6)).toEqual(Uint8Array.of(1, 2, 0, 0, 0, 0));
  await created.release();
  const append = await openFuseFile(fs, "/new", { flag: "a" });
  expect(await fs.append!(append.ino, append.fh, Uint8Array.of(7))).toMatchObject({ position: 7n, count: 1 });
  await append.release();
  expect(await readFuseFile(namespace, "/new")).toEqual(Uint8Array.of(1, 2, 0, 0, 0, 0, 7));
});

it("preserves readonly policy and refuses missing publication authority before lease acquisition", async () => {
  const { fs, events } = await fixture(false, 4, store => { delete store.publishVersion; });
  const readonly = createReadOnlyFuseFileSystem(fs);
  await expect(openFuseFile(readonly, "/file", { flag: "r", access: "write" })).rejects.toMatchObject({ code: "EROFS" });
  await expect(openFuseFile(fs, "/file", { flag: "r", access: "write" })).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(events.acquired).toBe(0);
  const reader = await openFuseFile(fs, "/file", { flag: "r" }); await reader.release();
  expect(events.released).toBe(1); await readonly.destroy();
});

it("updates a large immutable binary using bounded reads and one dirty page", async () => {
  const { fs, namespace, events } = await fixture(false, 65536, store => {
    store.readdir = async () => { throw new Error("must not mirror namespace"); };
    store.mkdir = async () => { throw new Error("must not create staging directories"); };
  }, { chunkBytes: 65536 });
  const data = new Uint8Array(16 * 1024 * 1024); data[0] = 19; data[data.length - 1] = 31;
  await writeFuseFile(namespace, "/large", data);
  const file = await openFuseFile(fs, "/large", { flag: "r", access: "readwrite" });
  const read = await fs.read(file.ino, file.fh, 0n, 1024 * 1024);
  expect(read.length).toBe(1024 * 1024); expect(read[0]).toBe(19);
  await fs.write!(file.ino, file.fh, BigInt(data.length - 1), Uint8Array.of(47)); await file.release();
  const output = await readFuseFile(namespace, "/large");
  expect(output[0]).toBe(19); expect(output.at(-1)).toBe(47);
  expect(events.largestRead).toBeLessThanOrEqual(65536);
});

it("bounds dirty-page metadata independently of payload bytes", async () => {
  const { fs, namespace } = await fixture(false, 1024, undefined, { chunkBytes: 1, maxStagedPages: 2 });
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  await expect(fs.write!(file.ino, file.fh, 0n, Uint8Array.of(1, 2, 3))).rejects.toMatchObject({ code: "ENOSPC" });
  await file.release(); expect(text(await readFuseFile(namespace, "/file"))).toBe("original");
});

it("drains an admitted publication-body read before retiring its lease", async () => {
  let finish!: () => void, entered!: () => void, publishing = false;
  const gate = new Promise<void>(resolve => { finish = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  const conflict = new FsError("EAGAIN"); let pending: Promise<unknown> | undefined;
  const { fs, events } = await fixture(false, 4, store => {
    const acquire = store.acquireVersion;
    store.acquireVersion = async (...args) => {
      const lease = await acquire(...args);
      return { ...lease, async read(...input) { if (publishing) { entered(); await gate; } return lease.read(...input); } };
    };
    store.publishVersion = async (_ino, _fh, _expected, source) => {
      publishing = true; pending = source[Symbol.asyncIterator]().next(); void pending.catch(() => {});
      await started; throw conflict;
    };
  });
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  await fs.write!(file.ino, file.fh, 4n, Uint8Array.of(1));
  let closed = false; const closing = file.release(); void closing.then(() => { closed = true; }, () => { closed = true; });
  await started; await new Promise(resolve => setImmediate(resolve));
  expect(closed).toBe(false); expect(events.released).toBe(0);
  finish(); await expect(closing).rejects.toBe(conflict); await Promise.allSettled([pending]);
});

it("forwards distinct lease tokens while keeping shared generation receipts", async () => {
  let next = 0; const forwarded: (string | undefined)[] = [], acquisitions: ObjectPublicationVersion[] = [];
  const wrap = (lease: ObjectPublicationVersion) => ({ ...lease, publicationToken: `lease-${++next}` });
  const { fs, namespace } = await fixture(false, 8, store => {
    const acquire = store.acquireVersion, publish = store.publishVersion!;
    store.acquireVersion = async (...args) => { const lease = wrap(await acquire(...args)); acquisitions.push(lease); return lease; };
    store.publishVersion = async (...args) => { forwarded.push(args[4].previousToken); return wrap(await publish(...args)); };
  });
  const first = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  const second = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  expect(acquisitions[0]!.stat.revision).toBe(acquisitions[1]!.stat.revision);
  expect(acquisitions[0]!.publicationToken).not.toBe(acquisitions[1]!.publicationToken);
  await fs.write!(second.ino, second.fh, 0n, bytes("two!")); await fs.flush!(second.ino, second.fh);
  await fs.write!(second.ino, second.fh, 0n, bytes("new!")); await fs.flush!(second.ino, second.fh);
  await fs.write!(first.ino, first.fh, 0n, bytes("old!"));
  await expect(fs.flush!(first.ino, first.fh)).rejects.toMatchObject({ code: "EAGAIN" });
  expect(forwarded).toEqual(["lease-2", "lease-3", "lease-1"]);
  expect(text(await readFuseFile(namespace, "/file"))).toBe("new!inal");
  await second.release(); await expect(first.release()).rejects.toMatchObject({ code: "EAGAIN" });
});

it("retains immutable reads after replacement and unlink with bounded oversized requests", async () => {
  const { fs, namespace } = await fixture(false, 4, undefined, { maxFileBytes: 64, maxOpenFiles: 2 });
  const file = await openFuseFile(fs, "/file", { flag: "r" });
  const before = await fs.getattr(file.ino, file.fh);
  await writeFuseFile(namespace, "/file", bytes("replaced")); await removeFusePath(namespace, "/file");
  expect(await fs.getattr(file.ino, file.fh)).toMatchObject({ ino: before.ino, size: 8n, revision: before.revision });
  await expect(async () => fs.read(file.ino, file.fh, -1n, 8)).rejects.toMatchObject({ code: "EINVAL" });
  expect(text(await fs.read(file.ino, file.fh, 4n, Number.MAX_SAFE_INTEGER))).toBe("inal");
  expect(await fs.read(file.ino, file.fh, 8n, 16)).toEqual(new Uint8Array());
  await file.release(); await expect(async () => fs.read(file.ino, file.fh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
});

it("supports zip and tar creation through the native object backend", async () => {
  const fs = createS3FuseFileSystem({ bucket: "objects", transport: new MockS3Client({ buckets: ["objects"] }) });
  await writeFuseFile(fs, "/hello.txt", bytes("archive payload"));
  const errors: unknown[] = [], shell = new Shell({ fs, onInternalError: error => { errors.push(error); } });
  for (const command of createArchiveCommands()) shell.commands.register(command);
  try {
    const result = await shell.exec("zip /archive.zip hello.txt && tar -cf /archive.tar hello.txt");
    expect(errors).toEqual([]); expect(result.stderr).toBe(""); expect(result.exitCode).toBe(0);
    expect((await statFusePath(fs, "/archive.zip")).size).toBeGreaterThan(0n);
    expect((await statFusePath(fs, "/archive.tar")).size).toBeGreaterThan(0n);
  } finally { await shell.dispose(); await fs.destroy(); }
});

it("enforces no-follow in native traversal before acquiring an object lease", async () => {
  const { fs, namespace, events } = await fixture();
  await symlinkFusePath(namespace, "/file", "/link");
  await expect(openFuseFile(fs, "/link", { flag: "r", noFollow: true })).rejects.toMatchObject({ code: "ELOOP" });
  expect(events.acquired).toBe(0);
  const file = await openFuseFile(fs, "/file", { flag: "r", noFollow: true });
  expect(text(await fs.read(file.ino, file.fh, 0n, 8))).toBe("original"); await file.release();
  expect(events.acquired).toBe(1);
});
