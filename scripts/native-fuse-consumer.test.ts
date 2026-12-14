import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-platform/safe-fs/core";

afterEach(() => {
  vi.doUnmock("node:fs/promises");
  vi.doUnmock("@poe-platform/safe-fs/node");
  vi.doUnmock("@poe-platform/safe-fs/core");
  vi.resetModules();
});

it.each([
  ["valid", ""],
  ["seek", "Installed native FUSE seek returned the wrong size"],
  ["read", "Installed native FUSE positioned read returned the wrong bytes"],
  ["foreign-inode", "Installed native FUSE accepted a foreign inode"],
  ["foreign-file", "Installed native FUSE accepted a foreign file handle"],
  ["foreign-directory", "Installed native FUSE accepted a foreign directory handle"],
  ["cancel-read", "Installed native FUSE read must preserve cancellation identity"],
  ["cancel-write", "Installed native FUSE write must preserve cancellation identity"],
  ["cancel-directory", "Installed native FUSE directory read must preserve cancellation identity"],
  ["release", "Installed native FUSE handle survived release"],
  ["directory-entries", "Installed native FUSE directory lost or repeated entries"],
  ["directory-cookie", "Installed native FUSE directory cookie must advance"],
  ["directory-replay", "Installed native FUSE directory cookie replay"],
  ["directory-release", "Installed native FUSE directory handle survived release"],
  ["directory-rewind", "Installed native FUSE directory failed to rewind after EOF"],
  ["directory-zero-entries", "Installed native FUSE zero-entry page changed contents or EOF"],
  ["directory-zero-eof", "Installed native FUSE zero-entry page changed contents or EOF"],
  ["mutation-rename", "Installed native FUSE rename left the old path"],
  ["mutation-unlink", "Installed native FUSE unlink left the renamed path"],
  ["mutation-retained-read", "Installed native FUSE retained handle lost bytes"],
  ["mutation-retained-write", "Installed native FUSE retained handle lost writes"],
  ["truncate-shrink", "Installed native FUSE retained truncate did not shrink contents"],
  ["truncate-grow", "Installed native FUSE retained truncate did not zero-fill growth"],
  ["truncate-replacement", "Installed native FUSE retained truncate changed the replacement file"],
  ["truncate-cancel", "Installed native FUSE truncate must preserve cancellation identity"],
  ["replacement-path", "Installed native FUSE replacement rename lost source bytes"],
  ["replacement-source", "Installed native FUSE replacement rename damaged the source handle"],
  ["replacement-target", "Installed native FUSE replacement rename damaged the old destination handle"],
  ["replacement-write", "Installed native FUSE old destination write changed the replacement"],
  ["hardlink-missing", "Installed native FUSE hard link unavailable"],
  ["hardlink-count", "Installed native FUSE hard link count did not increase"],
  ["hardlink-write", "Installed native FUSE hard link did not share writes"],
  ["hardlink-retained", "Installed native FUSE hard link lost retained contents"],
  ["byte-create", "Installed native FUSE collapsed distinct byte names"],
  ["byte-list", "Installed native FUSE directory changed byte names"],
  ["byte-rename", "Installed native FUSE rename left the original byte name"],
  ["byte-unlink", "Installed native FUSE unlink left a byte name"],
  ["symlink-lookup", "Installed native FUSE lookup followed a symlink"],
  ["symlink-target", "Installed native FUSE changed a symlink target"],
  ["confined-read", "Installed native FUSE read escaped its granted root"],
  ["confined-write", "Installed native FUSE write escaped its granted root"],
  ["confined-remove", "Installed native FUSE removal escaped its granted root"]
] as const)("checks the installed native filesystem: %s", async (defect, message) => {
  const expected = Buffer.from('{"name":"native-consumer"}');
  const fs = createMemoryFuseFileSystem();
  // The memory backend stores UTF-8 names; model native byte names without host files.
  const byteNames = new Map([0xfd, 0xfe, 0xff].map(byte => [byte, new TextEncoder().encode(`byte-${byte}`)]));
  const storedName = (name: Uint8Array) => name.length === 1 ? byteNames.get(name[0]) ?? name : name;
  const create = fs.create!.bind(fs), lookup = fs.lookup.bind(fs), rename = fs.rename!.bind(fs);
  const unlink = fs.unlink!.bind(fs), readdir = fs.readdir.bind(fs);
  fs.create = (parent, name, options) => create(parent, storedName(name), options);
  fs.lookup = (parent, name, options) => lookup(parent, storedName(name), options);
  fs.rename = (parent, name, destination, newName, options) => rename(parent, storedName(name), destination, storedName(newName), options);
  fs.unlink = (parent, name, options) => unlink(parent, storedName(name), options);
  fs.readdir = async (...args) => {
    const page = await readdir(...args);
    return { ...page, entries: page.entries.map(entry => {
      const raw = [...byteNames].find(([, name]) => Buffer.from(name).equals(entry.name));
      return raw ? { ...entry, name: Uint8Array.of(raw[0]) } : entry;
    }) };
  };
  await writeFuseFile(fs, "/package.json", expected);
  await writeFuseFile(fs, "/second", expected);
  const originalDestroy = fs.destroy.bind(fs);
  const destroy = vi.spyOn(fs, "destroy").mockImplementation(async () => {
    await expect(fs.lookup(fs.root, new TextEncoder().encode("native-mutations"))).rejects.toMatchObject({ code: "ENOENT" });
    await originalDestroy();
  });
  const release = vi.spyOn(fs, "release");
  const releasedir = vi.spyOn(fs, "releasedir");
  if (defect === "seek") fs.seekEnd = async () => 0n;
  if (defect === "read") fs.read = async (_ino, _fh, _offset, _size, controls) => {
    controls?.signal?.throwIfAborted();
    return new Uint8Array();
  };
  if (defect === "cancel-read") {
    const read = fs.read.bind(fs);
    fs.read = (ino, fh, offset, size) => read(ino, fh, offset, size);
  }
  if (defect === "cancel-write") {
    const write = fs.write.bind(fs);
    fs.write = (ino, fh, offset, bytes) => write(ino, fh, offset, bytes);
  }
  if (defect === "cancel-directory") {
    const readdir = fs.readdir.bind(fs);
    fs.readdir = (ino, fh, offset, size) => readdir(ino, fh, offset, size);
  }
  if (defect === "release") release.mockResolvedValue();
  if (defect.startsWith("truncate-")) {
    const setattr = fs.setattr!.bind(fs);
    fs.setattr = async (ino, changes, fh, options) => {
      if (defect === "truncate-shrink" && changes.size === 3n) return fs.getattr(ino, fh);
      const result = await setattr(ino, changes, fh, defect === "truncate-cancel" ? undefined : options);
      if (defect === "truncate-grow" && changes.size === 6n) {
        await fs.write!(ino, fh!, 3n, new TextEncoder().encode("old"));
      }
      if (defect === "truncate-replacement" && changes.size === 3n) {
        await writeFuseFile(fs, "/native-mutations/file", new TextEncoder().encode("damaged"));
      }
      return result;
    };
  }
  if (defect === "directory-entries") fs.readdir = async (ino, fh, offset, size, controls) => {
    if (size === 0) return readdir(ino, fh, offset, size, controls);
    controls?.signal?.throwIfAborted();
    return { entries: [], eof: true };
  };
  if (defect === "directory-cookie") {
    const readdir = fs.readdir.bind(fs);
    fs.readdir = async (...args) => {
      const page = await readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, nextOffset: 0n })) };
    };
  }
  if (defect === "directory-replay") {
    const readdir = fs.readdir.bind(fs);
    const seen = new Set<bigint>();
    fs.readdir = async (...args) => {
      if (args[3] === 0) return readdir(...args);
      if (args[2] !== 0n && seen.has(args[2])) return { entries: [], eof: true };
      seen.add(args[2]);
      return readdir(...args);
    };
  }
  if (defect === "directory-release") releasedir.mockResolvedValue();
  if (defect === "directory-rewind") {
    const readdir = fs.readdir.bind(fs);
    let ended = false;
    fs.readdir = async (...args) => {
      const page = await readdir(...args);
      if (args[0] === fs.root) {
        if (ended && args[2] === 0n) return { entries: [], eof: true };
        ended ||= page.eof;
      }
      return page;
    };
  }
  if (defect === "directory-zero-entries" || defect === "directory-zero-eof") {
    const readdir = fs.readdir.bind(fs);
    fs.readdir = async (...args) => {
      if (args[3] !== 0) return readdir(...args);
      const page = await readdir(...args);
      return defect === "directory-zero-eof"
        ? { ...page, eof: !page.eof }
        : readdir(args[0], args[1], args[2], 1, args[4]);
    };
  }
  if (defect.startsWith("replacement-")) {
    const rename = fs.rename!.bind(fs);
    fs.rename = async (...args) => {
      if (new TextDecoder().decode(args[1]) !== "replace-source") return rename(...args);
      if (defect === "replacement-path") return;
      const source = await fs.lookup(args[0], args[1]);
      const target = await fs.lookup(args[2], args[3]);
      try {
        await rename(...args);
        const read = fs.read.bind(fs);
        if (defect === "replacement-source" || defect === "replacement-target") {
          fs.read = (ino, fh, ...rest) => ino === (defect === "replacement-source" ? source.ino : target.ino)
            ? Promise.resolve(new Uint8Array()) : read(ino, fh, ...rest);
        }
        if (defect === "replacement-write") {
          const write = fs.write!.bind(fs);
          fs.write = async (...args) => {
            const written = await write(...args);
            if (args[0] === target.ino) await writeFuseFile(fs, "/native-mutations/replace-target", args[3]);
            return written;
          };
        }
      } finally {
        await fs.forget(source.ino, 1);
        await fs.forget(target.ino, 1);
      }
    };
  }
  if (defect.startsWith("hardlink-")) {
    const link = fs.link!.bind(fs);
    fs.link = async (...args) => {
      if (defect === "hardlink-missing") throw new Error("Installed native FUSE hard link unavailable");
      const entry = await link(...args);
      if (defect === "hardlink-count") {
        const getattr = fs.getattr.bind(fs);
        fs.getattr = async (...args) => ({ ...await getattr(...args), nlink: 1n });
      }
      if (defect === "hardlink-write") fs.write = async (_ino, _fh, _offset, data) => data.length;
      if (defect === "hardlink-retained") {
        const unlink = fs.unlink!.bind(fs);
        fs.unlink = async (...args) => {
          await unlink(...args);
          if (new TextDecoder().decode(args[1]) === "hardlink") fs.read = async () => new Uint8Array();
        };
      }
      return entry;
    };
  }
  if (defect === "byte-create") {
    const create = fs.create!.bind(fs);
    const lookup = fs.lookup.bind(fs);
    fs.create = (parent, name, options) => create(parent, name[0] >= 0xfd ? Uint8Array.of(0xff) : name, options);
    fs.lookup = (parent, name, options) => lookup(parent, name[0] >= 0xfd ? Uint8Array.of(0xff) : name, options);
  }
  if (defect === "byte-list") {
    const readdir = fs.readdir.bind(fs);
    fs.readdir = async (...args) => {
      const page = await readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({
        ...entry, name: new TextEncoder().encode(new TextDecoder().decode(entry.name))
      })) };
    };
  }
  if (defect === "byte-rename") {
    const rename = fs.rename!.bind(fs);
    fs.rename = async (...args) => {
      if (args[1][0] !== 0xff) await rename(...args);
    };
  }
  if (defect === "byte-unlink") {
    const unlink = fs.unlink!.bind(fs);
    fs.unlink = async (...args) => {
      if (args[1][0] !== 0xfd) return unlink(...args);
      fs.unlink = unlink;
    };
  }
  if (defect === "mutation-rename") fs.rename = async () => {};
  if (defect === "mutation-unlink") {
    const unlink = fs.unlink.bind(fs);
    fs.unlink = async (parent, name, ...args) => {
      fs.unlink = unlink;
      if (new TextDecoder().decode(name) !== "renamed") await unlink(parent, name, ...args);
    };
  }
  if (defect === "mutation-retained-read" || defect === "mutation-retained-write") {
    const unlink = fs.unlink.bind(fs);
    fs.unlink = async (...args) => {
      await unlink(...args);
      if (new TextDecoder().decode(args[1]) !== "renamed") return;
      if (defect === "mutation-retained-read") fs.read = async () => new Uint8Array();
      else fs.write = async (_ino, _fh, _offset, data, controls) => {
        controls?.signal?.throwIfAborted();
        return data.length;
      };
    };
  }
  if (defect === "symlink-lookup") {
    const lookup = fs.lookup.bind(fs);
    fs.lookup = async (...args) => {
      const entry = await lookup(...args);
      return entry.attr.type === "symlink" ? { ...entry, attr: { ...entry.attr, type: "file" } } : entry;
    };
  }
  if (defect === "symlink-target") fs.readlink = async () => new TextEncoder().encode("/wrong-target");
  if (defect.startsWith("confined-")) {
    vi.doMock("@poe-platform/safe-fs/core", async importOriginal => {
      const original = await importOriginal<typeof import("@poe-platform/safe-fs/core")>();
      return {
        ...original,
        readFuseFile: (adapter, path, options) => defect === "confined-read" && path === "/up/file"
          ? original.readFuseFile(adapter, "/native-mutations/file") : original.readFuseFile(adapter, path, options),
        writeFuseFile: (adapter, path, bytes, options) => defect === "confined-write" && path === "/up/file"
          ? original.writeFuseFile(adapter, "/native-mutations/file", bytes) : original.writeFuseFile(adapter, path, bytes, options),
        removeFusePath: (adapter, path, options) => defect === "confined-remove" && path === "/up/file"
          ? original.removeFusePath(adapter, "/native-mutations/file") : original.removeFusePath(adapter, path, options)
      } satisfies Partial<typeof original>;
    });
  }
  const foreignFileSystems: ReturnType<typeof createMemoryFuseFileSystem>[] = [];
  const open = vi.fn(async () => {
    if (open.mock.calls.length === 1) return fs;
    const foreign = createMemoryFuseFileSystem();
    foreignFileSystems.push(foreign);
    vi.spyOn(foreign, "destroy");
    await writeFuseFile(foreign, "/package.json", expected);
    if (defect === "foreign-inode") {
      const getattr = foreign.getattr.bind(foreign);
      foreign.getattr = async (...args) => {
        try { return await getattr(...args); }
        catch { return fs.getattr(...args); }
      };
    }
    if (defect === "foreign-file") foreign.read = async () => new Uint8Array(expected);
    if (defect === "foreign-directory") foreign.readdir = async () => ({ entries: [], eof: true });
    return foreign;
  });
  vi.doMock("node:fs/promises", () => ({ readFile: async () => expected, readdir: async () => ["package.json", "second"] }));
  vi.doMock("@poe-platform/safe-fs/node", () => ({ openRealFuseFileSystem: open }));
  if (defect === "valid") await import("./fixtures/native-fuse-consumer.mjs");
  else await expect(import("./fixtures/native-fuse-consumer.mjs")).rejects.toThrow(message);
  expect(open).toHaveBeenCalledWith(process.cwd());
  if (defect === "valid" || defect.startsWith("foreign-")) expect(open).toHaveBeenCalledTimes(2);
  for (const foreign of foreignFileSystems) expect(foreign.destroy).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalled();
  if (defect === "valid" || defect.startsWith("directory-") || defect.startsWith("mutation-")) expect(releasedir).toHaveBeenCalled();
  expect(destroy).toHaveBeenCalledOnce();
});
