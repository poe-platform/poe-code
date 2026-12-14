import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.doUnmock("@poe-platform/safe-fs");
  vi.doUnmock("@poe-platform/safe-fs/core");
  vi.resetModules();
});

it.each([
  ["entries", "Zero-sized FUSE directory read returned entries or EOF"],
  ["continuation", "Zero-sized FUSE directory continuation returned entries or EOF"],
  ["offset", "Zero-sized FUSE directory read accepted an invalid cookie"],
  ["cancellation", "Zero-sized FUSE directory read lost cancellation"],
  ["release", "Zero-sized FUSE directory read accepted a released handle"]
] as const)("rejects installed zero-sized directory failure: %s", async (failure, message) => {
  vi.doMock("@poe-platform/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("@poe-platform/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        const readdir = fs.readdir.bind(fs);
        const releasedir = fs.releasedir.bind(fs);
        const released = new Set<Parameters<typeof fs.releasedir>[1]>();
        fs.releasedir = async (ino, handle, ...args) => {
          await releasedir(ino, handle, ...args);
          released.add(handle);
        };
        fs.readdir = async (ino, handle, offset, count, options) => {
          if (count === 0) {
            if (failure === "entries") return readdir(ino, handle, offset, 1, options);
            if (failure === "continuation" && offset > 0n) return { entries: [], eof: true };
            if (failure === "offset" && offset < 0n ||
                failure === "cancellation" && options?.signal?.aborted ||
                failure === "release" && released.has(handle)) return { entries: [], eof: false };
          }
          return readdir(ino, handle, offset, count, options);
        };
        return fs;
      }
    };
  });
  await expect(import("./fixtures/safe-fuse-consumer.mjs")).rejects.toThrow(message);
});

it.each([
  ["metadata", "FUSE snapshot metadata changed through a retained handle"],
  ["end position", "FUSE snapshot end position changed through a retained handle"],
  ["write access", "FUSE snapshot must reject writes"]
] as const)("rejects installed snapshot failure: %s", async (failure, message) => {
  vi.doMock("@poe-platform/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("@poe-platform/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        const snapshots = new Set<Awaited<ReturnType<NonNullable<typeof fs.openSnapshot>>>>();
        const openSnapshot = fs.openSnapshot!.bind(fs);
        fs.openSnapshot = async (...args) => {
          const handle = await openSnapshot(...args);
          snapshots.add(handle);
          return handle;
        };
        if (failure === "metadata") {
          const getattr = fs.getattr.bind(fs);
          fs.getattr = (ino, handle, options) => getattr(ino,
            handle && snapshots.has(handle) ? undefined : handle, options);
        } else if (failure === "end position") {
          const seekEnd = fs.seekEnd!.bind(fs);
          fs.seekEnd = async (ino, handle, ...args) => snapshots.has(handle)
            ? (await fs.getattr(ino)).size : seekEnd(ino, handle, ...args);
        } else {
          const write = fs.write!.bind(fs);
          fs.write = async (ino, handle, offset, bytes, ...args) => snapshots.has(handle)
            ? bytes.byteLength : write(ino, handle, offset, bytes, ...args);
        }
        return fs;
      }
    };
  });
  await expect(import("./fixtures/safe-fuse-consumer.mjs")).rejects.toThrow(message);
});

it.each(["over-forget", "premature forget", "lost open pin", "leaked lookup"] as const)(
  "rejects installed lookup lifetime failure: %s", async failure => {
    vi.doMock("@poe-platform/safe-fs/core", async importOriginal => {
      const original = await importOriginal<typeof import("@poe-platform/safe-fs/core")>();
      return {
        ...original,
        createMemoryFuseFileSystem() {
          const fs = original.createMemoryFuseFileSystem();
          const forget = fs.forget.bind(fs);
          const read = fs.read.bind(fs);
          let tracked: Parameters<typeof fs.forget>[0] | undefined;
          let forgotten = 0;
          fs.forget = async (ino, count) => {
            if (count === 3) {
              tracked = ino;
              if (failure === "over-forget") return;
            }
            if (ino === tracked && count === 1) {
              forgotten++;
              if (failure === "premature forget" && forgotten === 1) return forget(ino, 2);
              if (failure === "leaked lookup" && forgotten === 2) return;
            }
            return forget(ino, count);
          };
          fs.read = async (ino, ...args) => {
            if (failure === "lost open pin" && ino === tracked && forgotten >= 2) {
              throw new original.FsError("EBADF", "Lost open pin after forget");
            }
            return read(ino, ...args);
          };
          return fs;
        }
      };
    });
    await expect(import("./fixtures/safe-fuse-consumer.mjs")).rejects.toThrow();
  }
);

it.each([
  ["@poe-platform/safe-fs", "MemoryFileSystem"],
  ["@poe-platform/safe-fs/core", "scopeFileSystem"],
  ["@poe-platform/safe-fs/core", "openFileDescriptor"]
])("rejects the legacy export %s / %s", async (specifier, name) => {
  vi.doMock(specifier, async importOriginal => ({
    ...await importOriginal<object>(),
    [name]: () => {}
  }));
  await expect(import("./fixtures/safe-fuse-consumer.mjs"))
    .rejects.toThrow(`Legacy filesystem export: ${specifier} ${name}`);
});

it.each([
  ["getattr", "Foreign FUSE inode must reject"],
  ["read", "Foreign FUSE file handle must reject"],
  ["readdir", "Foreign FUSE directory handle must reject"]
] as const)("rejects an installed runtime accepting foreign %s tokens", async (operation, message) => {
  const destroyed: ReturnType<typeof vi.fn>[] = [];
  vi.doMock("@poe-platform/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("@poe-platform/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        const destroy = vi.fn(fs.destroy.bind(fs));
        destroyed.push(destroy);
        fs.destroy = destroy;
        if (destroyed.length === 1) return fs;
        if (operation === "getattr") {
          const getattr = fs.getattr.bind(fs);
          fs.getattr = async (...args) => {
            try { return await getattr(...args); }
            catch (error) {
              if (!(error instanceof original.FsError) || error.code !== "EBADF") throw error;
              return getattr(fs.root);
            }
          };
        } else if (operation === "read") {
          const read = fs.read.bind(fs);
          fs.read = async (...args) => {
            try { return await read(...args); }
            catch (error) {
              if (!(error instanceof original.FsError) || error.code !== "EBADF") throw error;
              return new Uint8Array();
            }
          };
        } else {
          const readdir = fs.readdir.bind(fs);
          fs.readdir = async (...args) => {
            try { return await readdir(...args); }
            catch (error) {
              if (!(error instanceof original.FsError) || error.code !== "EBADF") throw error;
              return { entries: [], eof: true };
            }
          };
        }
        return fs;
      }
    };
  });
  await expect(import("./fixtures/safe-fuse-consumer.mjs")).rejects.toThrow(message);
  expect(destroyed).toHaveLength(2);
  for (const destroy of destroyed) expect(destroy).toHaveBeenCalledOnce();
});

it.each([
  ["buffered producer", "FUSE streamed write must settle before pulling another chunk"],
  ["ignored short write", "FUSE streamed write lost bytes after short writes"],
  ["ignored cancellation", "FUSE streamed write must preserve cancellation identity"],
  ["unclosed producer", "Canceled FUSE streamed write must close its producer"]
] as const)("rejects installed streamed writes with %s", async (failure, message) => {
  vi.doMock("@poe-platform/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("@poe-platform/safe-fs/core")>();
    return {
      ...original,
      async writeFuseFile(fs, path, input, options = {}) {
        if (path !== "/stream-write" || input instanceof Uint8Array) {
          return original.writeFuseFile(fs, path, input, options);
        }
        if (failure === "buffered producer") {
          const chunks = [];
          for await (const chunk of input) chunks.push(chunk);
          return original.writeFuseFile(fs, path, (async function* () { yield* chunks; })(), options);
        }
        if (failure === "ignored short write") {
          const write = fs.write!;
          fs.write = async (...args) => {
            await write(...args);
            return args[3].length;
          };
          try { return await original.writeFuseFile(fs, path, input, options); }
          finally { fs.write = write; }
        }
        if (failure === "ignored cancellation") {
          return original.writeFuseFile(fs, path, input, { ...options, signal: undefined });
        }
        const iterator = input[Symbol.asyncIterator]();
        return original.writeFuseFile(fs, path, {
          [Symbol.asyncIterator]: () => ({ next: iterator.next.bind(iterator) })
        }, options);
      }
    } satisfies typeof original;
  });
  await expect(import("./fixtures/safe-fuse-consumer.mjs")).rejects.toThrow(message);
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

it.each([
  ["overwrite history", "FUSE backup race must reject"],
  ["change contents", "FUSE backup race changed committed contents"],
  ["change history", "FUSE backup race changed competing history"],
  ["replace error", "FUSE backup race must reject"],
  ["skip producer", "FUSE backup race did not consume the competing producer"]
] as const)("rejects backup races that %s", async (failure, message) => {
  const destroyed: ReturnType<typeof vi.fn>[] = [];
  vi.doMock("@poe-platform/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("@poe-platform/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        const destroy = vi.fn(fs.destroy.bind(fs));
        destroyed.push(destroy);
        fs.destroy = destroy;
        const publish = fs.publish!.bind(fs);
        fs.publish = async (parent, name, source, options) => {
          if (new TextDecoder().decode(options.backup?.name) !== "raced-history") {
            return publish(parent, name, source, options);
          }
          if (failure === "skip producer") throw new original.FsError("EEXIST");
          try {
            return await publish(parent, name, source, options);
          } catch (error) {
            if (failure === "replace error") throw new original.FsError("EIO");
            if (failure === "overwrite history") {
              const backup = await fs.lookup(parent, options.backup!.name);
              try {
                return await publish(parent, name, original.toByteSource(new TextEncoder().encode("lost race")), {
                  ...options, backup: { ...options.backup!, expected: backup.attr.revision! }
                });
              } finally { await fs.forget(backup.ino, 1); }
            }
            await original.writeFuseFile(fs, failure === "change contents" ? "/file" : "/raced-history",
              new TextEncoder().encode("lost race"));
            throw error;
          }
        };
        return fs;
      }
    };
  });
  await expect(import("./fixtures/safe-fuse-consumer.mjs")).rejects.toThrow(message);
  expect(destroyed).toHaveLength(2);
  for (const destroy of destroyed) expect(destroy).toHaveBeenCalledOnce();
});

it.each([
  ["overwrite winner", "FUSE target race must reject"],
  ["create history", "FUSE target race created history"],
  ["replace error", "FUSE target race must reject"],
  ["skip producer", "FUSE target race did not consume the competing producer"]
] as const)("rejects target races that %s", async (failure, message) => {
  const destroyed: ReturnType<typeof vi.fn>[] = [];
  vi.doMock("@poe-platform/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("@poe-platform/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        const destroy = vi.fn(fs.destroy.bind(fs));
        destroyed.push(destroy);
        fs.destroy = destroy;
        const publish = fs.publish!.bind(fs);
        fs.publish = async (parent, name, source, options) => {
          if (new TextDecoder().decode(options.backup?.name) !== "target-race-history") {
            return publish(parent, name, source, options);
          }
          if (failure === "skip producer") throw new original.FsError("EAGAIN");
          try {
            return await publish(parent, name, source, options);
          } catch (error) {
            if (failure === "replace error") throw new original.FsError("EIO");
            if (failure === "overwrite winner") {
              const current = await fs.lookup(parent, name);
              try {
                return await publish(parent, name, original.toByteSource(new TextEncoder().encode("lost race")), {
                  ...options, expected: current.attr.revision!
                });
              } finally { await fs.forget(current.ino, 1); }
            }
            await original.writeFuseFile(fs, "/target-race-history", new TextEncoder().encode("lost race"));
            throw error;
          }
        };
        return fs;
      }
    };
  });
  await expect(import("./fixtures/safe-fuse-consumer.mjs")).rejects.toThrow(message);
  expect(destroyed).toHaveLength(2);
  for (const destroy of destroyed) expect(destroy).toHaveBeenCalledOnce();
});

it("exercises the public FUSE contract and destroys its filesystem", async () => {
  const destroy = vi.fn();
  vi.doMock("@poe-platform/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("@poe-platform/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        const dispose = fs.destroy.bind(fs);
        fs.destroy = () => { destroy(); return dispose(); };
        return fs;
      }
    };
  });
  await expect(import("./fixtures/safe-fuse-consumer.mjs")).resolves.toBeDefined();
  expect(destroy).toHaveBeenCalledTimes(2);
});

it.each([
  ["absolute symlink", "FUSE absolute symlink escaped its granted root"],
  ["read", "FUSE read escaped its granted root"],
  ["write", "FUSE write escaped its granted root"],
  ["remove", "FUSE removal escaped its granted root"]
] as const)("rejects installed root confinement failures in %s", async (failure, message) => {
  vi.doMock("@poe-platform/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("@poe-platform/safe-fs/core")>();
    return {
      ...original,
      readFuseFile(fs, path, options) {
        if (options?.root && (failure === "absolute symlink" && path === "/absolute"
          || failure === "read" && path === "/../file")) {
          return original.readFuseFile(fs, "/file");
        }
        return original.readFuseFile(fs, path, options);
      },
      writeFuseFile(fs, path, input, options) {
        if (options?.root && failure === "write" && path === "/../file") {
          return original.writeFuseFile(fs, "/file", input);
        }
        return original.writeFuseFile(fs, path, input, options);
      },
      removeFusePath(fs, path, options) {
        if (options?.root && failure === "remove" && path === "/../file") {
          return original.removeFusePath(fs, "/file");
        }
        return original.removeFusePath(fs, path, options);
      }
    } satisfies typeof original;
  });
  await expect(import("./fixtures/safe-fuse-consumer.mjs")).rejects.toThrow(message);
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
        const dispose = fs.destroy.bind(fs);
        fs.destroy = () => { destroy(); return dispose(); };
        if (failure === "directory continuation") {
          const readdir = fs.readdir.bind(fs);
          fs.readdir = (ino, handle, offset, count, options) => readdir(ino, handle, count === 0 ? offset : 0n, count, options);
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
            if (new TextDecoder().decode(args[1]) === "renamed") unlinked = true;
          };
          fs.read = async (...args) => unlinked ? new TextEncoder().encode("replacement") : read(...args);
        }
        return fs;
      }
    };
  });
  await expect(import("./fixtures/safe-fuse-consumer.mjs")).rejects.toThrow(message);
  expect(destroy).toHaveBeenCalledTimes(2);
});
