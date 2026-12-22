import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.doUnmock("poe-code/safe-fs");
  vi.doUnmock("poe-code/safe-fs/core");
  vi.doUnmock("poe-code/safe-bash/shell");
  vi.doUnmock("poe-code/safe-js/core");
  vi.doUnmock("poe-code/config");
  vi.resetModules();
});

it("uses the root shell with the canonical filesystem and retains caller ownership", async () => {
  await expect(import("./fixtures/root-fuse-consumer.mts")).resolves.toBeDefined();
});

it.each([
  ["poe-code/safe-fs", "MemoryFileSystem"],
  ["poe-code/safe-fs/core", "scopeFileSystem"],
  ["poe-code/safe-fs/core", "openFileDescriptor"]
])("rejects the root SDK's legacy export %s / %s", async (specifier, name) => {
  vi.doMock(specifier, async importOriginal => ({
    ...await importOriginal<object>(),
    [name]: () => {}
  }));
  await expect(import("./fixtures/root-fuse-consumer.mts"))
    .rejects.toThrow(`Legacy filesystem export: ${specifier} ${name}`);
});

it.each([
  ["range", "FUSE stream range start"],
  ["cancellation", "FUSE stream must preserve cancellation identity"],
  ["cleanup", "FUSE stream early return must release its handle"],
  ["backpressure", "FUSE stream must preserve backpressure"]
] as const)(
  "rejects installed streaming that loses %s", async (failure, message) => {
    vi.doMock("poe-code/safe-fs/core", async importOriginal => {
      const original = await importOriginal<typeof import("poe-code/safe-fs/core")>();
      return {
        ...original,
        readFuseFileStream(...args: Parameters<typeof original.readFuseFileStream>) {
          const [fs, path, options] = args;
          const stream = original.readFuseFileStream(fs, path, {
            ...options,
            ...(failure === "range" ? { start: 0 } : {}),
            ...(failure === "cancellation" ? { signal: undefined } : {})
          });
          if (failure === "cleanup") stream.return = async value => ({ done: true, value });
          if (failure === "backpressure") {
            return (async function* () {
              const chunks = [];
              for await (const chunk of stream) chunks.push(chunk);
              yield* chunks;
            })();
          }
          return stream;
        }
      };
    });
    await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow(message);
  }
);

it.each([
  ["rm /remove-file", "Ordinary rm must remove"],
  ["rm -rf /remove-directory", "Ordinary rm must remove"],
  ["trash-put /trash-file", "Explicit trash must invoke"]
])("rejects a shell that reports success without performing %s", async (command, failure) => {
  vi.doMock("poe-code/safe-bash/shell", async importOriginal => {
    const original = await importOriginal<typeof import("poe-code/safe-bash/shell")>();
    return {
      ...original,
      Shell: class extends original.Shell {
        override exec(...args: Parameters<InstanceType<typeof original.Shell>["exec"]>) {
          if (args[0] === command) return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
          return super.exec(...args);
        }
      }
    };
  });
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow(failure);
});

it("rejects ordinary rm that invokes trash integration", async () => {
  vi.doMock("poe-code/safe-bash/shell", async importOriginal => {
    const original = await importOriginal<typeof import("poe-code/safe-bash/shell")>();
    return {
      ...original,
      Shell: class extends original.Shell {
        override async exec(...args: Parameters<InstanceType<typeof original.Shell>["exec"]>) {
          if (args[0] === "rm /remove-file") await super.exec("trash-list", { cwd: "/trash" });
          return super.exec(...args);
        }
      }
    };
  });
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("Ordinary rm must not invoke trash");
});

it("rejects publication that ignores a stale revision", async () => {
  vi.doMock("poe-code/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("poe-code/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        const publish = fs.publish!.bind(fs);
        fs.publish = async (parent, name, source, options) => {
          const current = await fs.lookup(parent, name);
          try {
            return await publish(parent, name, source, { ...options, expected: current.attr.revision! });
          } finally {
            await fs.forget(current.ino, 1);
          }
        };
        return fs;
      }
    };
  });
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("Stale FUSE publication");
});

it("rejects publication that aliases the backup to the retained inode", async () => {
  vi.doMock("poe-code/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("poe-code/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        const publish = fs.publish!.bind(fs);
        fs.publish = (parent, name, source, options) => publish(parent, name, source, {
          ...options,
          ...(options.backup ? { backup: { ...options.backup, rename: true } } : {})
        });
        return fs;
      }
    };
  });
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("FUSE backup");
});

it.each(["overwrite history", "change primary", "change history"])(
  "rejects a backup collision that can %s", async failure => {
    vi.doMock("poe-code/safe-fs/core", async importOriginal => {
      const original = await importOriginal<typeof import("poe-code/safe-fs/core")>();
      return {
        ...original,
        createMemoryFuseFileSystem() {
          const fs = original.createMemoryFuseFileSystem();
          const publish = fs.publish!.bind(fs);
          fs.publish = async (parent, name, source, options) => {
            if (options.backup?.expected === null) {
              let backup;
              try {
                backup = await fs.lookup(options.backup.parent, options.backup.name);
              } catch (error) {
                if (!(error instanceof original.FsError) || error.code !== "ENOENT") throw error;
              }
              if (backup) {
                await fs.forget(backup.ino, 1);
                if (failure === "overwrite history") {
                  return publish(parent, name, source, {
                    ...options, backup: { ...options.backup, expected: backup.attr.revision! }
                  });
                }
                try {
                  return await publish(parent, name, source, options);
                } catch (error) {
                  await original.writeFuseFile(fs, failure === "change primary" ? "/after" : "/backup",
                    new TextEncoder().encode("corrupted"));
                  throw error;
                }
              }
            }
            return publish(parent, name, source, options);
          };
          return fs;
        }
      };
    });
    await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("FUSE backup collision");
  }
);

it.each(["accept partial input", "replace error", "change primary", "create history"])(
  "rejects failed publication streams that %s", async failure => {
    vi.doMock("poe-code/safe-fs/core", async importOriginal => {
      const original = await importOriginal<typeof import("poe-code/safe-fs/core")>();
      return {
        ...original,
        createMemoryFuseFileSystem() {
          const fs = original.createMemoryFuseFileSystem();
          const publish = fs.publish!.bind(fs);
          fs.publish = (parent, name, source, options) => publish(parent, name, (async function* () {
            try {
              yield* source;
            } catch (error) {
              if (failure === "accept partial input") return;
              if (failure === "replace error") throw new Error("lost producer error");
              await original.writeFuseFile(fs, failure === "change primary" ? "/after" : "/failed-backup",
                new TextEncoder().encode("partial"));
              throw error;
            }
          })(), options);
          return fs;
        }
      };
    });
    await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("FUSE producer failure");
  }
);

it("rejects snapshots that expose later writes to the retained inode", async () => {
  vi.doMock("poe-code/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("poe-code/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        fs.openSnapshot = ino => fs.open(ino, { access: "read" });
        return fs;
      }
    };
  });
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("FUSE snapshot");
});

it.each(["overwrite winner", "change winner", "create history", "change history", "replace error"])(
  "rejects publication races that %s", async failure => {
    vi.doMock("poe-code/safe-fs/core", async importOriginal => {
      const original = await importOriginal<typeof import("poe-code/safe-fs/core")>();
      return {
        ...original,
        createMemoryFuseFileSystem() {
          const fs = original.createMemoryFuseFileSystem();
          const publish = fs.publish!.bind(fs);
          fs.publish = async (parent, name, source, options) => {
            if (new TextDecoder().decode(options.backup?.name) !== "raced-backup") {
              return publish(parent, name, source, options);
            }
            if (failure === "overwrite winner") {
              const chunks = [];
              for await (const chunk of source) chunks.push(chunk);
              const current = await fs.lookup(parent, name);
              try {
                return await publish(parent, name, (async function* () { yield* chunks; })(),
                  { ...options, expected: current.attr.revision! });
              } finally { await fs.forget(current.ino, 1); }
            }
            try {
              return await publish(parent, name, source, options);
            } catch (error) {
              if (failure === "replace error") throw new original.FsError("EIO");
              await original.writeFuseFile(fs,
                failure === "change winner" ? "/after" : failure === "change history" ? "/backup" : "/raced-backup",
                new TextEncoder().encode("lost race"));
              throw error;
            }
          };
          return fs;
        }
      };
    });
    await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("FUSE publication race");
  }
);

it("rejects publication that ignores cancellation", async () => {
  vi.doMock("poe-code/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("poe-code/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        const publish = fs.publish!.bind(fs);
        fs.publish = (parent, name, source, options) => publish(parent, name, source, { ...options, signal: undefined });
        return fs;
      }
    };
  });
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("Canceled FUSE publication");
});

it("rejects a filesystem that invalidates retained file handles after unlink", async () => {
  vi.doMock("poe-code/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("poe-code/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        const read = fs.read.bind(fs);
        fs.read = async (...args) => {
          const stat = await fs.getattr(args[0], args[1]);
          if (stat.nlink === 0n) return new Uint8Array();
          return read(...args);
        };
        return fs;
      }
    };
  });
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("Retained FUSE handle");
});

it("rejects a filesystem that loses directory entries after the first page", async () => {
  vi.doMock("poe-code/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("poe-code/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        const readdir = fs.readdir.bind(fs);
        fs.readdir = async (...args) => args[2] === 0n
          ? readdir(...args)
          : { entries: [], eof: true };
        return fs;
      }
    };
  });
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("FUSE directory cookies");
});

it.each([
  ["zero bound", "FUSE zero-entry directory probe"],
  ["rewind", "FUSE directory rewind"],
  ["replay", "FUSE directory cookie replay"],
  ["EOF", "FUSE directory EOF"],
  ["release", "Released FUSE directory handle"]
] as const)("rejects installed directory handles that lose %s", async (failure, message) => {
  vi.doMock("poe-code/safe-fs/core", async importOriginal => {
    const original = await importOriginal<typeof import("poe-code/safe-fs/core")>();
    return {
      ...original,
      createMemoryFuseFileSystem() {
        const fs = original.createMemoryFuseFileSystem();
        const readdir = fs.readdir.bind(fs);
        const offsets = new Set<bigint>();
        fs.readdir = async (ino, dh, offset, maximum, options) => {
          if (ino !== fs.root) return readdir(ino, dh, offset, maximum, options);
          if (maximum > 0) {
            if (offsets.has(offset) && (failure === "rewind" && offset === 0n || failure === "replay" && offset !== 0n)) {
              return { entries: [], eof: true };
            }
            offsets.add(offset);
          }
          const page = await readdir(ino, dh, offset, failure === "zero bound" && maximum === 0 ? 1 : maximum, options);
          return failure === "EOF" ? { ...page, eof: false } : page;
        };
        if (failure === "release") fs.releasedir = async () => {};
        return fs;
      }
    };
  });
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow(message);
});

it("rejects a shell that cannot use the consumer's FUSE filesystem and disposes it", async () => {
  const dispose = vi.fn(async () => {});
  vi.doMock("poe-code/safe-bash/shell", () => ({
    Shell: class {
      exec = async () => ({ exitCode: 1, stdout: "", stderr: "foreign filesystem" });
      dispose = dispose;
    }
  }));
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("foreign filesystem");
  expect(dispose).toHaveBeenCalledOnce();
});

it("rejects a shell that reports success without writing to the shared filesystem", async () => {
  const dispose = vi.fn(async () => {});
  vi.doMock("poe-code/safe-bash/shell", () => ({
    Shell: class {
      exec = async () => ({ exitCode: 0, stdout: "", stderr: "" });
      dispose = dispose;
    }
  }));
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toMatchObject({ code: "ENOENT" });
  expect(dispose).toHaveBeenCalledOnce();
});

it("rejects SafeJS execution failures against the consumer's FUSE filesystem", async () => {
  vi.doMock("poe-code/safe-js/core", async importOriginal => ({
    ...await importOriginal<typeof import("poe-code/safe-js/core")>(),
    run: async () => ({ ok: false, error: { message: "foreign filesystem" } })
  }));
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("foreign filesystem");
});

it("rejects SafeJS success without writing to the shared filesystem", async () => {
  vi.doMock("poe-code/safe-js/core", async importOriginal => ({
    ...await importOriginal<typeof import("poe-code/safe-js/core")>(),
    run: async () => ({ ok: true, returnValue: "FUSE consumer" })
  }));
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects configuration reads that ignore the shared filesystem", async () => {
  vi.doMock("poe-code/config", async importOriginal => ({
    ...await importOriginal<typeof import("poe-code/config")>(),
    createConfigStore: () => ({ scope: () => ({ get: async () => "wrong value" }) })
  }));
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("Root configuration could not read public SafeFS");
});

it("rejects configuration writes that report success without updating the shared filesystem", async () => {
  vi.doMock("poe-code/config", async importOriginal => ({
    ...await importOriginal<typeof import("poe-code/config")>(),
    createConfigStore: () => ({ scope: () => ({
      get: async () => "FUSE consumer",
      set: async () => {}
    }) })
  }));
  await expect(import("./fixtures/root-fuse-consumer.mts")).rejects.toThrow("Root configuration did not write to public SafeFS");
});

it("accepts the current trash-list display while checking filesystem integration", async () => {
  vi.doMock("poe-code/safe-bash/shell", async importOriginal => {
    const original = await importOriginal<typeof import("poe-code/safe-bash/shell")>();
    return { ...original, Shell: class extends original.Shell {
      override async exec(...args: Parameters<InstanceType<typeof original.Shell>["exec"]>) {
        const result = await super.exec(...args);
        return args[0] === "trash-list" ? { ...result, stdout: "2026-12-01 /trash-file\n" } : result;
      }
    } };
  });
  await expect(import("./fixtures/root-fuse-consumer.mts")).resolves.toBeDefined();
});
