import { expect, it, vi } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { objectPublicationFixture as fixture, createObjectPublicationTestStore } from "./helpers/object-publication.js";
import { createObjectFilePublicationConformanceCases } from "../src/testing/object-publication.js";
import { openFuseFile, readFuseFile, readFuseFileStream, writeFuseFile, statFusePath } from "../src/fs/fuse-runtime.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { Shell } from "../../safe-bash/src/shell/shell.js";
import { streamCommands } from "../../safe-bash/src/commands/streams.js";
import { PythonFileSystem } from "../src/python/index.js";
const bytes = (text: string) => new TextEncoder().encode(text);

for (const conformance of createObjectFilePublicationConformanceCases({ requireStaging: true, async createFixture() {
  const { store, events } = await createObjectPublicationTestStore(true);
  return { store, dispose() { expect(events.retired).toBe(events.stages); expect(events.released).toBe(events.acquired); } };
} })) it(conformance.name, conformance.run);

it("does not qualify a backend without spill support", async () => {
  const { store } = await createObjectPublicationTestStore();
  const [qualification] = createObjectFilePublicationConformanceCases({ requireStaging: true, createFixture: () => ({ store, dispose() {} }) });
  await expect(qualification!.run()).rejects.toThrow("conformance requires private object staging");
});

it("copies 9 MiB using one working page", async () => {
  const chunkBytes = 65536, size = 9 * 1024 * 1024, chunk = new Uint8Array(chunkBytes).fill(173);
  const { fs, namespace, events } = await fixture(true, chunkBytes, undefined, { chunkBytes, maxStagedPages: 1, maxFileBytes: 100 * 1024 * 1024 });
  await writeFuseFile(namespace, "/source", (async function* () { for (let offset = 0; offset < size; offset += chunkBytes) yield chunk; })());
  const reader = await openFuseFile(fs, "/source", { flag: "r" }), writer = await openFuseFile(fs, "/target", { flag: "wx" });
  for (let offset = 0n; offset < BigInt(size); offset += BigInt(chunkBytes)) {
    const data = await fs.read(reader.ino, reader.fh, offset, chunkBytes);
    expect(await fs.write!(writer.ino, writer.fh, offset, data)).toBe(data.length);
  }
  await reader.release(); await writer.release();
  expect((await statFusePath(namespace, "/target")).size).toBe(BigInt(size));
  for await (const data of readFuseFileStream(namespace, "/target", { chunkSize: chunkBytes })) expect(Buffer.compare(data, chunk)).toBe(0);
  expect(events.publishedBytes).toBe(size); expect(events.stageWrites).toBe(size); expect(events.stages).toBe(1); expect(events.retired).toBe(1);
});

it("writes to the 100 MiB limit without intermediate publication or growing uploads", async () => {
  const chunkBytes = 65536, maxFileBytes = 100 * 1024 * 1024, chunk = new Uint8Array(chunkBytes).fill(237);
  const { fs, namespace, events } = await fixture(true, chunkBytes, undefined, { chunkBytes, maxStagedPages: 1, maxFileBytes });
  const file = await openFuseFile(fs, "/large", { flag: "wx", mode: 0o640 });
  for (let offset = 0; offset < maxFileBytes; offset += chunkBytes) await fs.write!(file.ino, file.fh, BigInt(offset), chunk);
  expect((await statFusePath(namespace, "/large")).size).toBe(0n); expect(events.publications).toBe(0);
  await expect(fs.write!(file.ino, file.fh, BigInt(maxFileBytes), Uint8Array.of(1))).rejects.toMatchObject({ code: "EFBIG" });
  await file.release();
  const stat = await statFusePath(namespace, "/large"); expect(stat.size).toBe(BigInt(maxFileBytes)); expect(stat.mode! & 0o777).toBe(0o640);
  for await (const data of readFuseFileStream(namespace, "/large", { chunkSize: chunkBytes })) expect(Buffer.compare(data, chunk)).toBe(0);
  expect(events.stageWrites).toBe(maxFileBytes); expect(events.stageReads).toBe(maxFileBytes);
  expect(events.publishedBytes).toBe(maxFileBytes); expect(events.publications).toBe(1);
  expect(events.largestChunk).toBeLessThanOrEqual(chunkBytes); expect(events.retired).toBe(1);
});

it("writes beyond the staging budget without manual flush", async () => {
  const { fs, namespace, events } = await fixture(true, 65536, undefined, { chunkBytes: 65536, maxStagedPages: 1 });
  const file = await openFuseFile(fs, "/binary", { flag: "wx" }), chunk = new Uint8Array(65536).fill(255);
  for (let index = 0; index < 3; index++) expect(await fs.write!(file.ino, file.fh, BigInt(index * chunk.length), chunk)).toBe(chunk.length);
  expect((await statFusePath(namespace, "/binary")).size).toBe(0n);
  await file.release(); expect((await statFusePath(namespace, "/binary")).size).toBe(3n * BigInt(chunk.length)); expect(events.retired).toBe(1);
});

it("retains readers, conditional conflicts, modes and private staged visibility", async () => {
  const { fs, namespace, events } = await fixture(true);
  await writeFuseFile(namespace, "/file", Uint8Array.of(1, 2, 3, 4));
  const entry = await namespace.lookup(namespace.root, bytes("file")); await namespace.setattr!(entry.ino, { mode: 0o600 }); await namespace.forget(entry.ino, 1);
  const reader = await openFuseFile(fs, "/file", { flag: "r" }), winner = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  const loser = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  const content = Uint8Array.of(7, 8, 9, 10, 11, 12, 13, 14);
  await fs.write!(winner.ino, winner.fh, 0n, content); await fs.write!(loser.ino, loser.fh, 0n, Uint8Array.of(99));
  expect(await readFuseFile(namespace, "/file")).toEqual(Uint8Array.of(1, 2, 3, 4));
  expect(await fs.read(winner.ino, winner.fh, 0n, 8)).toEqual(content);
  await fs.flush!(winner.ino, winner.fh); await expect(fs.flush!(loser.ino, loser.fh)).rejects.toMatchObject({ code: "EAGAIN" });
  await expect(loser.release()).rejects.toMatchObject({ code: "EAGAIN" });
  expect(await fs.read(reader.ino, reader.fh, 0n, 4)).toEqual(Uint8Array.of(1, 2, 3, 4));
  expect((await statFusePath(namespace, "/file")).mode! & 0o777).toBe(0o600);
  await expect(fs.write!(reader.ino, reader.fh, 0n, Uint8Array.of(1))).rejects.toMatchObject({ code: "EBADF" });
  await winner.release(); await reader.release(); expect(events.retired).toBe(2);
});

it("preserves partial pages, sparse growth, truncation and native append positions", async () => {
  const { fs, namespace, events } = await fixture(true);
  await writeFuseFile(namespace, "/file", Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8));
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  await fs.write!(file.ino, file.fh, 1n, Uint8Array.of(42)); await fs.write!(file.ino, file.fh, 7n, Uint8Array.of(99));
  await fs.setattr!(file.ino, { size: 3n }, file.fh); await fs.setattr!(file.ino, { size: 12n }, file.fh);
  await fs.write!(file.ino, file.fh, 11n, Uint8Array.of(77));
  expect(await fs.read(file.ino, file.fh, 0n, 12)).toEqual(Uint8Array.of(1, 42, 3, 0, 0, 0, 0, 0, 0, 0, 0, 77));
  await fs.flush!(file.ino, file.fh); await fs.write!(file.ino, file.fh, 4n, Uint8Array.of(13)); await file.release();
  const append = await openFuseFile(fs, "/file", { flag: "a" });
  expect(await fs.append!(append.ino, append.fh, Uint8Array.of(14))).toEqual({ position: 13n, count: 1 }); await append.release();
  expect(await readFuseFile(namespace, "/file")).toEqual(Uint8Array.of(1, 42, 3, 0, 13, 0, 0, 0, 0, 0, 0, 77, 14)); expect(events.retired).toBe(3);
});

it.each([{ maxStagedBytes: 4, maxStagedPages: 4 }, { maxStagedBytes: 16, maxStagedPages: 1 }])("shares one working page across concurrent handles under %j", async limits => {
  let finish!: () => void, entered!: () => void, active = 0, peak = 0;
  const gate = new Promise<void>(resolve => { finish = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  const { fs, events } = await fixture(true, limits.maxStagedBytes, store => {
    const create = store.createStaging!;
    store.createStaging = async (...args) => { const stage = await create(...args); return { ...stage, async writePage(...input) {
      active++; peak = Math.max(peak, active); entered();
      try { await gate; await stage.writePage(...input); } finally { active--; }
    } }; };
  }, limits);
  const first = await openFuseFile(fs, "/first", { flag: "wx" }), second = await openFuseFile(fs, "/second", { flag: "wx" });
  const writing = fs.write!(first.ino, first.fh, 0n, new Uint8Array(8)); await started;
  let settled = false; const pending = fs.write!(second.ino, second.fh, 0n, new Uint8Array(4)).then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve)); expect(settled).toBe(false); expect(active).toBe(1);
  finish(); await Promise.all([writing, pending]); await first.release(); await second.release();
  expect(peak).toBe(1); expect(events.stageWrites).toBe(12); expect(events.retired).toBe(2);
});

it.each([false, null])("cancels a waiting writer without releasing another writer's page: %j", async reason => {
  let finish!: () => void, entered!: () => void, active = 0;
  const gate = new Promise<void>(resolve => { finish = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  const { fs } = await fixture(true, 4, store => {
    const create = store.createStaging!;
    store.createStaging = async (...args) => { const stage = await create(...args); return { ...stage, async writePage(...input) {
      active++; entered(); try { await gate; await stage.writePage(...input); } finally { active--; }
    } }; };
  });
  const first = await openFuseFile(fs, "/first", { flag: "wx" }), second = await openFuseFile(fs, "/second", { flag: "wx" });
  const writing = fs.write!(first.ino, first.fh, 0n, new Uint8Array(4)); await started;
  const controller = new AbortController();
  const pending = fs.write!(second.ino, second.fh, 0n, new Uint8Array(4), { signal: controller.signal }).catch(error => ({ error }));
  await new Promise(resolve => setImmediate(resolve)); controller.abort(reason); expect(await pending).toEqual({ error: reason });
  expect(active).toBe(1); finish(); await writing; await first.release(); await second.release();
});

it.each(["spill", "publication"])("poisons a failed %s without publishing or retrying unflushed bytes", async phase => {
  const reason = new Error(`${phase} failed`); let written = 0;
  const { fs, namespace, events } = await fixture(true, 4, store => {
    if (phase === "publication") store.publishVersion = async () => { throw reason; };
    else { const create = store.createStaging!; store.createStaging = async (...args) => { const stage = await create(...args); return { ...stage, async writePage(...input) {
      if (written === 4) throw reason; await stage.writePage(...input); written += input[1].length;
    } }; }; }
  });
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  if (phase === "spill") expect(await fs.write!(file.ino, file.fh, 0n, new Uint8Array(8))).toBe(4);
  else { await fs.write!(file.ino, file.fh, 0n, new Uint8Array(8)); await expect(fs.flush!(file.ino, file.fh)).rejects.toBe(reason); }
  await expect(fs.write!(file.ino, file.fh, 0n, Uint8Array.of(9))).rejects.toBe(reason); await expect(file.release()).rejects.toBe(reason);
  expect(await readFuseFile(namespace, "/file")).toEqual(bytes("original")); expect(events.publications).toBe(0);
});

it.each(["spill", "publication"])("cancels %s and permits explicitly discarding its private content", async phase => {
  const controller = new AbortController();
  const { fs, namespace, events } = await fixture(true, 4, store => {
    if (phase === "publication") store.publishVersion = async () => { controller.abort(false); throw false; };
    else { const create = store.createStaging!; store.createStaging = async (...args) => { const stage = await create(...args); return { ...stage, async writePage() { controller.abort(false); throw false; } }; }; }
  });
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  if (phase === "spill") await expect(fs.write!(file.ino, file.fh, 0n, new Uint8Array(8), { signal: controller.signal })).rejects.toBe(false);
  else { await fs.write!(file.ino, file.fh, 0n, new Uint8Array(8)); await expect(fs.flush!(file.ino, file.fh, { signal: controller.signal })).rejects.toBe(false); }
  await fs.release(file.ino, file.fh, { discard: true }); await fs.forget(file.ino, 1);
  expect(await readFuseFile(namespace, "/file")).toEqual(bytes("original")); expect(events.publications).toBe(0);
});

it("retires both leases even when staging cleanup fails after publication", async () => {
  const reason = new Error("staging cleanup failed");
  const { fs, namespace, events } = await fixture(true, 4, store => {
    const create = store.createStaging!; store.createStaging = async (...args) => { const stage = await create(...args); return { ...stage, async close() { await stage.close(); throw reason; } }; };
  }, { maxOpenFiles: 1 });
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" }); await fs.write!(file.ino, file.fh, 0n, new Uint8Array(8));
  await expect(file.release()).rejects.toBe(reason); expect((await statFusePath(namespace, "/file")).size).toBe(8n);
  expect(events.retired).toBe(1); expect(events.released).toBe(events.acquired);
  const next = await openFuseFile(fs, "/file", { flag: "r" }); await next.release();
});

it("drains a staging handle acquired after cancellation", async () => {
  let finish!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  const { fs, events } = await fixture(true, 4, store => {
    const create = store.createStaging!; store.createStaging = async (...args) => { const stage = await create(...args); entered(); await gate; return stage; };
  });
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" }), controller = new AbortController();
  let settled = false; const writing = fs.write!(file.ino, file.fh, 0n, new Uint8Array(4), { signal: controller.signal }).catch(error => { settled = true; return { error }; });
  await started; controller.abort(null); await new Promise(resolve => setImmediate(resolve)); expect(settled).toBe(false);
  finish(); expect(await writing).toEqual({ error: null }); await file.release(); expect(events.retired).toBe(1); expect(events.stageWrites).toBe(0);
});

it.each(["writePage", "truncate"])("never publishes a failed private %s mutation", async method => {
  const reason = new Error("unknown private mutation outcome"); let failing = false;
  const { fs, namespace } = await fixture(true, 4, store => {
    const create = store.createStaging!; store.createStaging = async (...args) => { const stage = await create(...args); return { ...stage,
      async writePage(...input) { await stage.writePage(...input); if (failing && method === "writePage") throw reason; },
      async truncate(...input) { await stage.truncate(...input); if (failing && method === "truncate") throw reason; },
    }; };
  });
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" }); await fs.write!(file.ino, file.fh, 0n, Uint8Array.of(1, 2, 3, 4)); failing = true;
  await expect(method === "writePage" ? fs.write!(file.ino, file.fh, 4n, Uint8Array.of(5, 6, 7, 8)) : fs.setattr!(file.ino, { size: 2n }, file.fh)).rejects.toBe(reason);
  await expect(file.release()).rejects.toBe(reason); expect(await readFuseFile(namespace, "/file")).toEqual(bytes("original"));
});

it("releases a page reservation on invalid reads without stranding other handles", async () => {
  let invalid = true;
  const { fs, events } = await fixture(true, 4, store => {
    const create = store.createStaging!; store.createStaging = async (...args) => { const stage = await create(...args); return { ...stage,
      async readPage(...input) { return invalid ? new Uint8Array(5) : stage.readPage(...input); },
    }; };
  });
  const first = await openFuseFile(fs, "/first", { flag: "wx", access: "readwrite" }); await fs.write!(first.ino, first.fh, 0n, new Uint8Array(4));
  await expect(fs.read(first.ino, first.fh, 0n, 4)).rejects.toMatchObject({ code: "EIO" }); invalid = false;
  const second = await openFuseFile(fs, "/second", { flag: "wx" }); await fs.write!(second.ino, second.fh, 0n, new Uint8Array(8));
  await first.release(); await second.release(); expect(events.retired).toBe(2);
});

it("keeps acknowledged publication when cancellation arrives with its receipt", async () => {
  const controller = new AbortController();
  const { fs, namespace } = await fixture(true, 4, store => {
    const publish = store.publishVersion!; store.publishVersion = async (...args) => { const result = await publish(...args); controller.abort(false); return result; };
  });
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" }); await fs.write!(file.ino, file.fh, 0n, new Uint8Array(8));
  await expect(fs.flush!(file.ino, file.fh, { signal: controller.signal })).rejects.toBe(false); await file.release();
  expect(await readFuseFile(namespace, "/file")).toEqual(new Uint8Array(8));
});

it("keeps accepted bytes when a later write is refused before admission", async () => {
  const { fs, namespace } = await fixture(true);
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" }); await fs.write!(file.ino, file.fh, 0n, Uint8Array.of(1, 2, 3, 4));
  const controller = new AbortController(); controller.abort(false);
  await expect(async () => fs.write!(file.ino, file.fh, 4n, new Uint8Array(4), { signal: controller.signal })).rejects.toBe(false);
  await file.release(); expect((await readFuseFile(namespace, "/file")).slice(0, 4)).toEqual(Uint8Array.of(1, 2, 3, 4));
});

it("requires native backend authorization before acquiring private staging", async () => {
  const { fs, events } = await fixture(true, 4, store => { store.acquireVersion = async () => { throw new FsError("EACCES"); }; });
  await expect(openFuseFile(fs, "/file", { flag: "r", access: "write" })).rejects.toMatchObject({ code: "EACCES" });
  expect(events.stages).toBe(0); expect(events.publications).toBe(0);
});

it("rejects a spill budget smaller than one page", async () => {
  const { fs, events } = await fixture(true, 3);
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "write" });
  await expect(fs.write!(file.ino, file.fh, 0n, Uint8Array.of(1))).rejects.toMatchObject({ code: "ENOSPC" });
  await expect(file.release()).rejects.toMatchObject({ code: "ENOSPC" }); expect(events.stageWrites).toBe(0);
});

it("qualifies a staging provider requiring finite maxFileBytes", async () => {
  for (const conformance of createObjectFilePublicationConformanceCases({ requireStaging: true, async createFixture() {
    const { store, events } = await createObjectPublicationTestStore(true, store => {
      const create = store.createStaging!; store.createStaging = (ino, fh, options) => {
        if (!Number.isSafeInteger(options.maxFileBytes) || options.maxFileBytes <= 0) throw new FsError("EINVAL");
        return create(ino, fh, options);
      };
    });
    return { store, dispose() { expect(events.retired).toBe(events.stages); expect(events.released).toBe(events.acquired); } };
  } })) await conformance.run();
});

it("does not allocate redundant full-page buffers for aligned private writes", async () => {
  const { fs } = await fixture(true, 65536, undefined, { chunkBytes: 65536, maxStagedPages: 1 });
  const file = await openFuseFile(fs, "/aligned", { flag: "wx", access: "readwrite" });
  const input = new Uint8Array(2 * 65536 + 7).fill(173), NativeArray = Uint8Array; let allocations = 0;
  vi.stubGlobal("Uint8Array", new Proxy(NativeArray, { construct(target, args) { if (args[0] === 65536) allocations++; return Reflect.construct(target, args); } }));
  try { expect(await fs.write!(file.ino, file.fh, 0n, input.subarray(7))).toBe(2 * 65536); expect(allocations).toBe(0); }
  finally { vi.unstubAllGlobals(); }
  input.fill(0); expect((await fs.read(file.ino, file.fh, 0n, 2 * 65536)).every(byte => byte === 173)).toBe(true); await file.release();
});

it("native object Shell and Python writes preserve payloads beyond one read page", async () => {
  const fs = createS3FuseFileSystem({ bucket: "objects", transport: new MockS3Client({ buckets: ["objects"] }) });
  const input = new Uint8Array(2 * 65536 + 7).fill(173); await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs }); shell.commands.register(streamCommands().find(command => command.name === "cat")!);
  const python = new PythonFileSystem(fs, { cwd: "/" });
  try {
    const result = await shell.exec("cat /input > /copied"); expect(result.exitCode, result.stderr).toBe(0); expect(await readFuseFile(fs, "/copied")).toEqual(input);
    const file = await python.dispatch({ op: "open", args: ["/python", 1 | 64 | 512] }), chunk = new Uint8Array(65536).fill(255);
    for (let index = 0; index < 3; index++) expect(await python.dispatch({ op: "write", args: [file, chunk, null] })).toBe(chunk.length);
    await python.dispatch({ op: "close", args: [file] }); expect(await readFuseFile(fs, "/python")).toEqual(new Uint8Array(3 * chunk.length).fill(255));
  } finally { await python.close(); await shell.dispose(); await fs.destroy(); }
});
