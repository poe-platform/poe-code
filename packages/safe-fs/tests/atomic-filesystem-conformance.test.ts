import { describe, expect, it, vi } from "vitest";
import type { FuseEntry, FuseFileSystem, FuseRevision, FuseStat } from "../src/contracts/fuse.js";
import { FsError } from "../src/contracts/errors.js";
import { collectBytes } from "../src/contracts/io.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { mkdirFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { writeFuseFile } from "../src/fs/fuse-runtime.js";
import { createAtomicFileSystemConformance, type AtomicFileSystemConformanceFixture } from "../src/testing/atomic-filesystem.js";

async function fixture(): Promise<AtomicFileSystemConformanceFixture> {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/conformance");
  return { fs, root: "/conformance", dispose: () => fs.destroy() };
}

describe("portable native atomic filesystem conformance", () => {
  for (const entry of createAtomicFileSystemConformance({ createFixture: fixture, includeSymlinks: true })) it(entry.name, entry.run);

  it("validates backend generations when every public observation returns a fresh receipt", async () => {
    const suite = createAtomicFileSystemConformance({ includeSymlinks: true, createFixture: async () => {
      const current = await fixture(), backing = current.fs, fs = { ...backing };
      const revisions = new WeakMap<FuseRevision, FuseRevision>();
      const describe = (stat: FuseStat): FuseStat => {
        if (stat.revision === undefined) return stat;
        const revision = {} as FuseRevision;
        revisions.set(revision, stat.revision);
        return { ...stat, revision };
      };
      const decode = (expected: FuseRevision | null): FuseRevision | null => {
        if (expected === null) return null;
        const receipt = revisions.get(expected);
        if (receipt === undefined) throw new FsError("EAGAIN");
        return receipt;
      };
      const controls: Record<string, number> = { getattr: 2, create: 2, setattr: 3, publish: 3, publishSymlink: 3, mkdir: 3, unlink: 2, rmdir: 2 };
      for (const [name, method] of Object.entries(backing)) if (typeof method === "function") {
        Reflect.set(fs, name, async (...args: unknown[]) => {
          const index = controls[name], options = index === undefined ? undefined : args[index] as {
            expected?: FuseRevision | null; entries?: readonly { expected: FuseRevision | null }[];
          } | undefined;
          if (options) args[index!] = { ...options,
            ...(options.expected === undefined ? {} : { expected: decode(options.expected) }),
            ...(options.entries === undefined ? {} : { entries: options.entries.map(entry => ({ ...entry, expected: decode(entry.expected) })) }),
          };
          const result = await Reflect.apply(method, backing, args);
          if (name === "getattr" || name === "setattr") return describe(result as FuseStat);
          if (result && typeof result === "object" && "ino" in result && "attr" in result) {
            const entry = result as FuseEntry;
            return { ...entry, attr: describe(entry.attr) };
          }
          return result;
        });
      }
      return { ...current, fs };
    } });
    for (const entry of suite) await entry.run();
  });

  it("is lazy, uniquely named, and disposes a fresh fixture after each run", async () => {
    const disposed = vi.fn(), created = new Set<FuseFileSystem>();
    const createFixture = vi.fn(async () => {
      const current = await fixture(); created.add(current.fs);
      return { ...current, async dispose() { disposed(); await current.dispose(); } };
    });
    const suite = createAtomicFileSystemConformance({ createFixture });
    expect(createFixture).not.toHaveBeenCalled();
    expect(new Set(suite.map(entry => entry.name)).size).toBe(suite.length);
    for (const entry of suite) await entry.run();
    await suite[0]!.run();
    expect(created.size).toBe(suite.length + 1); expect(disposed).toHaveBeenCalledTimes(suite.length + 1);
  });

  it("supports independent peer scopes and retires their acquired references", async () => {
    let peerPublications = 0;
    const suite = createAtomicFileSystemConformance({ createFixture: async () => {
      const current = await fixture();
      const peer = scopeFuseFileSystem(current.fs, () => {}, new AbortController().signal);
      const publish = peer.publish!;
      peer.publish = (...args) => { peerPublications++; return publish(...args); };
      return { ...current, peer, async dispose() { await peer.destroy(); await current.dispose(); } };
    } });
    for (const name of ["conditional create has one winner", "conditional update has one winner"]) await suite.find(entry => entry.name === name)!.run();
    expect(peerPublications).toBe(2);
  });

  it("supports a filesystem root without requiring directory revisions", async () => {
    const suite = createAtomicFileSystemConformance({ createFixture: () => {
      const fs = createMemoryFuseFileSystem();
      const withoutDirectoryRevision = (stat: FuseStat): FuseStat => {
        if (stat.type !== "directory") return stat;
        const { revision: ignoredRevision, ...directory } = stat;
        return directory;
      };
      const getattr = fs.getattr, lookup = fs.lookup, mkdir = fs.mkdir!;
      fs.getattr = async (...args) => withoutDirectoryRevision(await getattr(...args));
      fs.lookup = async (...args) => { const entry = await lookup(...args); return { ...entry, attr: withoutDirectoryRevision(entry.attr) }; };
      fs.mkdir = async (...args) => { const entry = await mkdir(...args); return { ...entry, attr: withoutDirectoryRevision(entry.attr) }; };
      return { fs, root: "/", dispose: () => fs.destroy() };
    } });
    for (const entry of suite) await entry.run();
  });

  for (const method of ["publish", "unlink", "mkdir", "rmdir", "setattr", "rename"] as const) it(`rejects missing ${method} before mutations`, async () => {
    const disposed = vi.fn();
    const suite = createAtomicFileSystemConformance({ createFixture: async () => {
      const current = await fixture(); delete current.fs[method];
      return { ...current, async dispose() { disposed(); await current.dispose(); } };
    } });
    await expect(suite[0]!.run()).rejects.toThrow(`required method ${method}`);
    expect(disposed).toHaveBeenCalledOnce();
  });

  for (const capability of ["atomicPublication", "conditionalRemoval"] as const) it(`rejects unavailable ${capability}`, async () => {
    const suite = createAtomicFileSystemConformance({ createFixture: async () => {
      const current = await fixture(), getattr = current.fs.getattr;
      current.fs.getattr = async (...args) => ({ ...await getattr(...args), [capability]: false });
      const lookup = current.fs.lookup;
      current.fs.lookup = async (...args) => { const entry = await lookup(...args); return { ...entry, attr: { ...entry.attr, [capability]: false } }; };
      return current;
    } });
    await expect(suite[0]!.run()).rejects.toThrow(`required capability ${capability}`);
  });

  for (const supports of [false, true]) it(`checks the advertised refusal of identity-preserving publication (implementation supports it: ${supports})`, async () => {
    const suite = createAtomicFileSystemConformance({ createFixture: async () => {
      const current = await fixture(), fs = current.fs, lookup = fs.lookup, publish = fs.publish!;
      fs.lookup = async (...args) => {
        const result = await lookup(...args);
        return { ...result, attr: { ...result.attr, preserveIdentityPublication: false } };
      };
      fs.publish = (...args) => args[3].preserveIdentity && !supports ? Promise.reject(new FsError("ENOTSUP")) : publish(...args);
      return current;
    } });
    for (const entry of suite.filter(entry => entry.name.includes("retained identity"))) {
      if (supports) await expect(entry.run()).rejects.toThrow("expected rejection (ENOTSUP)");
      else await entry.run();
    }
  });

  for (const root of ["", "relative", "/trailing/", "/../escape", "/a//b", "/nul\0"]) it(`rejects unsafe root ${JSON.stringify(root)}`, async () => {
    const current = await fixture(), publish = vi.spyOn(current.fs, "publish");
    const suite = createAtomicFileSystemConformance({ createFixture: () => ({ ...current, root }) });
    await expect(suite[0]!.run()).rejects.toThrow("normalized absolute path");
    expect(publish).not.toHaveBeenCalled();
  });

  for (const symlink of [false, true]) it(`rejects ${symlink ? "symlink" : "nonempty"} fixture roots`, async () => {
    const current = await fixture();
    if (symlink) await symlinkFusePath(current.fs, "/conformance", "/link");
    else await writeFuseFile(current.fs, "/conformance/unexpected", Uint8Array.of(9));
    const suite = createAtomicFileSystemConformance({ createFixture: () => ({ ...current, root: symlink ? "/link" : current.root }) });
    await expect(suite[0]!.run()).rejects.toThrow(symlink ? "owned directory" : "unexpected directory entries");
  });

  it("awaits disposal and reports its failure", async () => {
    const suite = createAtomicFileSystemConformance({ createFixture: async () => {
      const current = await fixture();
      return { ...current, async dispose() { await current.dispose(); throw new Error("dispose failed"); } };
    } });
    await expect(suite[0]!.run()).rejects.toThrow("dispose failed");
  });

  const defects: { name: string; corrupt(fs: FuseFileSystem): void }[] = [
    { name: "conditional create has one winner", corrupt(fs) {
      fs.publish = async (parent, name, source) => {
        const entry = await fs.create!(parent, name, { flag: "w" });
        try {
          await fs.write!(entry.ino, entry.fh, 0n, await collectBytes(source, { maxBytes: 1024 }));
          return { ...entry, attr: await fs.getattr(entry.ino, entry.fh) };
        } finally { await fs.release(entry.ino, entry.fh); }
      };
    } },
    { name: "parent replacement refuses guarded publication and removal", corrupt(fs) {
      const publish = fs.publish!;
      fs.publish = (parent, name, source, options) => { const { ancestors: ignoredAncestors, ...controls } = options; return publish(parent, name, source, controls); };
    } },
    { name: "pre-aborted operations leave entries unchanged", corrupt(fs) {
      const publish = fs.publish!;
      fs.publish = (parent, name, source, options) => { const { signal: ignoredSignal, ...controls } = options; return publish(parent, name, source, controls); };
    } },
    { name: "owned cleanup refuses replacement output", corrupt(fs) {
      const publish = fs.publish!;
      fs.publish = async (...args) => {
        const entry = await publish(...args);
        return { ...entry, ...(entry.cleanup ? { cleanup: { close: () => entry.cleanup!.close(), async remove() {
          await fs.unlink!(args[0], args[1]); throw new FsError("EAGAIN");
        } } } : {}) };
      };
    } },
  ];
  for (const defect of defects) it(`detects destructive provider behavior: ${defect.name}`, async () => {
    const disposed = vi.fn();
    const suite = createAtomicFileSystemConformance({ createFixture: async () => {
      const current = await fixture(); defect.corrupt(current.fs);
      return { ...current, async dispose() { disposed(); await current.dispose(); } };
    } });
    await expect(suite.find(entry => entry.name === defect.name)!.run()).rejects.toThrow();
    expect(disposed).toHaveBeenCalledOnce();
  });

  it("selects symlink checks explicitly", async () => {
    expect(createAtomicFileSystemConformance({ createFixture: fixture }).some(entry => entry.name.includes("symlink"))).toBe(false);
    const suite = createAtomicFileSystemConformance({ includeSymlinks: true, createFixture: async () => {
      const current = await fixture(); delete current.fs.publishSymlink; return current;
    } });
    await expect(suite[0]!.run()).rejects.toThrow("selected method publishSymlink");
  });
});
