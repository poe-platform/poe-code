import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.doUnmock("@poe-platform/safe-fs/core");
  vi.resetModules();
});

it.each([
  ["ignored signal", "FUSE stream must preserve cancellation identity"],
  ["extra read", "Canceled FUSE stream must not read again"],
  ["leaked handle", "Canceled FUSE stream must release its handle"]
] as const)("rejects canceled reads with %s", async (failure, message) => {
  vi.doMock("@poe-platform/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("@poe-platform/safe-fs/core")>();
    return {
      ...original,
      readFuseFileStream(fs, path, options = {}) {
        const stream = original.readFuseFileStream(fs, path, { ...options, signal: undefined });
        if (failure === "ignored signal") return stream;
        return (async function* () {
          try {
            yield (await stream.next()).value;
            if (failure === "extra read") await stream.next();
            throw options.signal?.reason;
          } finally {
            if (failure !== "leaked handle") await stream.return(undefined);
          }
        })();
      }
    } satisfies typeof original;
  });
  await expect(import("./fixtures/safe-fuse-consumer.mjs")).rejects.toThrow(message);
});

it.each([
  ["ignored signal", "Canceled FUSE publication must preserve cancellation identity"],
  ["unclosed producer", "Canceled FUSE publication must close its producer"],
  ["changed contents", "Canceled FUSE publication changed committed contents"],
  ["changed history", "Canceled FUSE publication changed existing history"],
  ["created history", "Canceled FUSE publication created history"]
] as const)("rejects canceled publication with %s", async (failure, message) => {
  let producer: AsyncIterator<Uint8Array> | undefined;
  vi.doMock("@poe-platform/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("@poe-platform/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        const publish = fs.publish!.bind(fs);
        fs.publish = async (parent, name, source, options) => {
          if (!options.signal) return publish(parent, name, source, options);
          if (failure === "ignored signal") return publish(parent, name, source, { ...options, signal: undefined });
          const iterator = source[Symbol.asyncIterator]();
          if (failure === "unclosed producer") producer = iterator;
          const input = failure === "unclosed producer" ? {
            [Symbol.asyncIterator]: () => ({ next: () => iterator.next() })
          } : source;
          try {
            return await publish(parent, name, input, options);
          } catch (error) {
            const target = failure === "changed contents" ? "/file"
              : failure === "changed history" ? "/history"
              : failure === "created history" ? "/canceled-history" : undefined;
            if (target) await original.writeFuseFile(fs, target, new TextEncoder().encode("corrupt"));
            throw error;
          }
        };
        return fs;
      }
    };
  });
  try {
    await expect(import("./fixtures/safe-fuse-consumer.mjs")).rejects.toThrow(message);
  } finally {
    await producer?.return?.();
  }
});

it("exercises the public FUSE contract and destroys its filesystem", async () => {
  const destroy = vi.fn();
  vi.doMock("@poe-platform/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("@poe-platform/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        destroy.mockImplementation(fs.destroy.bind(fs));
        fs.destroy = destroy;
        return fs;
      }
    };
  });
  await expect(import("./fixtures/safe-fuse-consumer.mjs")).resolves.toBeDefined();
  expect(destroy).toHaveBeenCalledOnce();
});

it.each([
  ["directory continuation", "FUSE directory cookies lost or repeated entries"],
  ["directory release", "Released FUSE directory handle must reject"],
  ["stale revision", "Stale FUSE publication must reject"],
  ["history identity", "FUSE history changed through a retained handle"],
  ["producer error", "FUSE publication must preserve producer errors"],
  ["retained handle", "FUSE retained handle lost bytes after rename, unlink and path reuse"]
] as const)("rejects broken %s and destroys the filesystem", async (failure, message) => {
  const destroy = vi.fn();
  vi.doMock("@poe-platform/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("@poe-platform/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        destroy.mockImplementation(fs.destroy.bind(fs));
        fs.destroy = destroy;
        if (failure === "directory continuation") {
          const readdir = fs.readdir.bind(fs);
          fs.readdir = (ino, handle, _offset, count) => readdir(ino, handle, 0n, count);
        }
        if (failure === "directory release") fs.releasedir = async () => {};
        if (failure === "stale revision") {
          const publish = fs.publish!.bind(fs);
          fs.publish = async (parent, name, source, options) => {
            const current = await fs.lookup(parent, name);
            try {
              return await publish(parent, name, source, { ...options, expected: current.attr.revision! });
            } finally {
              await fs.forget(current.ino, 1);
            }
          };
        }
        if (failure === "history identity") {
          const publish = fs.publish!.bind(fs);
          fs.publish = (parent, name, source, options) => publish(parent, name, source, {
            ...options, ...(options.backup ? { backup: { ...options.backup, rename: true } } : {})
          });
        }
        if (failure === "producer error") {
          const publish = fs.publish!.bind(fs);
          fs.publish = (parent, name, source, options) => publish(parent, name, (async function* () {
            try { yield* source; } catch { /* Simulate silently accepting an incomplete producer. */ }
          })(), options);
        }
        if (failure === "retained handle") {
          const unlink = fs.unlink!.bind(fs);
          const read = fs.read.bind(fs);
          let unlinked = false;
          fs.unlink = async (...args) => {
            await unlink(...args);
            unlinked = true;
          };
          fs.read = async (...args) => unlinked ? new TextEncoder().encode("replacement") : read(...args);
        }
        return fs;
      }
    };
  });
  await expect(import("./fixtures/safe-fuse-consumer.mjs")).rejects.toThrow(message);
  expect(destroy).toHaveBeenCalledOnce();
});
