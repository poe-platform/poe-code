import { expect, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { writeFuseFile } from "../../src/fs/fuse-runtime.js";
import { collectBytes } from "../../src/contracts/io.js";
import { FsError } from "../../src/contracts/errors.js";
import type { FsOptions } from "../../src/contracts/filesystem.js";
import { registerFuseIdentity, resolveFuseIdentity } from "../../src/fs/fuse-identity.js";
import { fuseAtomicInspections } from "../../src/fs/fuse-atomic.js";
import type { FuseInode, FuseFileHandle, FuseRevision, FuseStat, FuseEntry, FuseGetattrOptions } from "../../src/contracts/fuse.js";
import { createObjectPublicationFuseFileSystem, type ObjectPublicationStore, type ObjectPublicationVersion, type ObjectPublicationOptions } from "../../src/fs/object-publication/fuse.js";
const bytes = (text: string) => new TextEncoder().encode(text);

export async function createObjectPublicationTestStore(spill = false, configure?: (store: ObjectPublicationStore) => void, options: ObjectPublicationOptions = {}) {
  const chunkBytes = options.chunkBytes ?? 4;
  const memory = createMemoryFuseFileSystem();
  // This test backend serializes its native namespace and generation commits.
  // The production provider never reconstructs authority from names or paths.
  let queue: Promise<unknown> = Promise.resolve();
  const atomic = <T>(action: () => Promise<T>): Promise<T> => {
    const result = queue.then(action); queue = result.catch(() => {}); return result;
  };
  const namespace = { ...memory };
  const generations = new WeakMap<FuseInode, FuseRevision>();
  const describe = (ino: FuseInode, attr: FuseStat): FuseStat => {
    if (attr.type !== "file") return attr;
    if (!generations.has(ino)) generations.set(ino, attr.revision!);
    return { ...attr, revision: generations.get(ino)! };
  };
  for (const [name, method] of Object.entries(memory)) if (typeof method === "function") {
    Reflect.set(namespace, name, (...args: unknown[]) => atomic(async () => {
      const expected = name === "getattr" ? (args[2] as FuseGetattrOptions | undefined)?.expected : undefined;
      if (name === "getattr" && args[2]) {
        const { expected: ignoredExpected, ...controls } = args[2] as FuseGetattrOptions;
        args[2] = controls;
      }
      const result = await Reflect.apply(method, memory, args);
      if (["write", "append", "setattr"].includes(name)) generations.delete(args[0] as FuseInode);
      if (name === "getattr" || name === "setattr") {
        const attr = describe(args[0] as FuseInode, result as FuseStat);
        if (expected !== undefined && expected !== attr.revision) throw new FsError("EAGAIN");
        return attr;
      }
      if (result && typeof result === "object" && "ino" in result && "attr" in result) {
        const entry = result as FuseEntry;
        if ("creation" in result && result.creation === "truncated") generations.delete(entry.ino);
        return { ...entry, attr: describe(entry.ino, entry.attr) };
      }
      return result;
    }));
  }
  namespace.publish = async (parent, name, source, controls) => {
    const data = await collectBytes(source, controls);
    return atomic(async () => {
      let prior: FuseEntry | undefined;
      try { prior = await memory.lookup(parent, name, controls); }
      catch (error) { if (!(error instanceof FsError) || error.code !== "ENOENT") throw error; }
      try {
        if ((prior ? describe(prior.ino, prior.attr).revision : null) !== controls.expected) throw new FsError("EAGAIN");
        const result = await memory.publish!(parent, name, (async function* () { yield data; })(), {
          ...controls, expected: prior?.attr.revision ?? null,
        });
        generations.delete(result.ino);
        return { ...result, attr: describe(result.ino, result.attr) };
      } finally { if (prior) await memory.forget(prior.ino, 1); }
    });
  };
  delete namespace.publishSymlink;
  await writeFuseFile(namespace, "/file", bytes("original"));
  const events = { acquired: 0, released: 0, stages: 0, retired: 0, publications: 0, largestRead: 0, largestChunk: 0,
    stageWrites: 0, stageReads: 0, publishedBytes: 0 };
  const acquire = async (ino: FuseInode, held: FuseFileHandle): Promise<ObjectPublicationVersion> => {
    const stat = describe(ino, await memory.getattr(ino, held));
    const fh = await memory.open(ino);
    const data = await memory.read(ino, fh, 0n, Number(stat.size));
    await memory.release(ino, fh);
    const token = String(++events.acquired);
    let closed = false;
    return { stat: { ...stat, revision: stat.revision! }, publicationToken: token,
      async read(offset, count, options) {
        options?.signal?.throwIfAborted();
        if (closed) throw new FsError("EBADF");
        events.largestRead = Math.max(events.largestRead, count);
        return data.slice(Number(offset), Number(offset) + count);
      },
      async close() { if (!closed) { closed = true; events.released++; } },
    };
  };
  const store: ObjectPublicationStore = {
    ...namespace,
    acquireVersion(ino, fh, options) {
      return atomic(async () => { options.signal?.throwIfAborted(); return acquire(ino, fh); });
    },
    async publishVersion(ino, fh, expected, source, options) {
      expect(options.previousToken).toBeDefined();
      const data = await collectBytes((async function* () {
        for await (const chunk of source) { events.largestChunk = Math.max(events.largestChunk, chunk.byteLength); yield chunk; }
      })(), {});
      expect(BigInt(data.byteLength)).toBe(options.size);
      return atomic(async () => {
        options.signal?.throwIfAborted();
        if (describe(ino, await memory.getattr(ino, fh)).revision !== expected) throw new FsError("EAGAIN");
        await memory.setattr!(ino, { size: options.size }, fh);
        await memory.write!(ino, fh, 0n, data);
        generations.delete(ino);
        events.publications++;
        events.publishedBytes += data.length;
        return acquire(ino, fh);
      });
    },
    ...(spill ? { async createStaging() {
      events.stages++;
      const pages = new Map<bigint, Uint8Array>();
      return {
        async readPage(index: bigint, controls?: FsOptions) {
          controls?.signal?.throwIfAborted(); const page = pages.get(index);
          events.stageReads += page?.length ?? 0; return page?.slice();
        },
        async writePage(index: bigint, data: Uint8Array, controls?: FsOptions) {
          controls?.signal?.throwIfAborted(); pages.set(index, data.slice()); events.stageWrites += data.length;
        },
        async truncate(size: bigint, controls?: FsOptions) {
          controls?.signal?.throwIfAborted();
          for (const [index, page] of pages) {
            if (index * BigInt(chunkBytes) >= size) pages.delete(index);
            else if ((index + 1n) * BigInt(chunkBytes) > size) page.fill(0, Number(size % BigInt(chunkBytes)));
          }
        },
        async close() { pages.clear(); events.retired++; },
      };
    } } : {}),
  };
  registerFuseIdentity(store, (ino, options) => resolveFuseIdentity(memory, ino, options));
  const inspection = fuseAtomicInspections.get(memory)!;
  fuseAtomicInspections.set(store, { ...inspection, getattr: ino => describe(ino, inspection.getattr(ino)) });
  configure?.(store);
  return { namespace, store, events };
}

export async function objectPublicationFixture(spill = false, maxStagedBytes = 4, configure?: (store: ObjectPublicationStore) => void, options: ObjectPublicationOptions = {}) {
  const { namespace, store, events } = await createObjectPublicationTestStore(spill, configure, options);
  const chunkBytes = options.chunkBytes ?? 4;
  const fs = createObjectPublicationFuseFileSystem(store, { chunkBytes, maxStagedBytes, ...options });
  onTestFinished(async () => {
    await fs.destroy(); await namespace.destroy();
    expect(events.released).toBe(events.acquired);
    expect(events.retired).toBe(events.stages);
  });
  return { fs, namespace, store, events };
}
