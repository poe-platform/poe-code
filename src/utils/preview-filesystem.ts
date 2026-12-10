import { FsError, isFsError, type FuseFileSystem, type FuseInode, type FuseEntry, type FuseStat, type FsOptions } from "@poe-code/safe-fs/contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";

/** Copy touched entries into private memory. A preview never mutates its base,
 * and does not require atomic comparisons against a separately mutable host. */
export function createPreviewFileSystem(base: FuseFileSystem): FuseFileSystem {
  const memory = createMemoryFuseFileSystem();
  const directories = new Map<FuseInode, FuseInode>([[memory.root, base.root]]);
  const loaded = new Map<FuseInode, Set<string>>();
  const listed = new Set<FuseInode>();
  const pins: FuseInode[] = [];
  let queue = Promise.resolve();
  let closed = false;
  let destruction: Promise<void> | undefined;

  const load = async (parent: FuseInode, name: Uint8Array, options: FsOptions = {}): Promise<void> => {
    options = { signal: options.signal };
    options.signal?.throwIfAborted();
    const original = directories.get(parent), key = Array.from(name).join(",");
    if (original === undefined || loaded.get(parent)?.has(key) || listed.has(parent)) return;
    let names = loaded.get(parent);
    if (!names) loaded.set(parent, names = new Set());
    let entry;
    try { entry = await base.lookup(original, name, options); }
    catch (error) {
      if (!isFsError(error, "ENOENT")) throw error;
      names.add(key);
      return;
    }
    let retained = false;
    try {
      const attr = entry.attr;
      let copy;
      if (attr.type === "directory") {
        copy = await memory.mkdir!(parent, name, (attr.mode ?? 0o755) & 0o7777, options);
        directories.set(copy.ino, entry.ino);
        pins.push(entry.ino);
        retained = true;
      } else if (attr.type === "symlink") {
        copy = await memory.symlink!(parent, name, await base.readlink(entry.ino, options), options);
      } else if (attr.type === "file") {
        const ino = entry.ino;
        const source = (async function* () {
          const fh = await base.open(ino, { ...options, access: "read" });
          try {
            let offset = 0n;
            while (true) {
              const bytes = await base.read(ino, fh, offset, 65_536, options);
              if (!bytes.length) return;
              offset += BigInt(bytes.length);
              yield bytes;
            }
          } finally { await base.release(ino, fh); }
        })();
        copy = await memory.publish!(parent, name, source, { ...options, expected: null, mode: (attr.mode ?? 0o644) & 0o7777 });
      } else throw new FsError("ENOTSUP");
      // Keep the copied inode pinned so later lookups retain the directory's
      // source association even after the caller forgets its own reference.
      await memory.setattr!(copy.ino, { atimeNs: attr.atimeNs, mtimeNs: attr.mtimeNs });
      names.add(key);
    } finally { if (!retained) await base.forget(entry.ino, 1); }
  };

  const list = async (ino: FuseInode, options: FsOptions = {}): Promise<void> => {
    options.signal?.throwIfAborted();
    const original = directories.get(ino);
    if (original === undefined || listed.has(ino)) return;
    const dh = await base.opendir(original, options);
    try {
      let offset = 0n;
      while (true) {
        const page = await base.readdir(original, dh, offset, 128, options);
        for (const entry of page.entries) await load(ino, entry.name, options);
        if (page.eof) break;
        offset = page.entries.at(-1)!.nextOffset;
      }
      listed.add(ino);
    } finally { await base.releasedir(original, dh); }
  };

  // Serialize hydration before each namespace operation. The memory backend
  // then owns all revision checks, retained handles, renames and removals.
  return new Proxy(memory, {
    get(target, key, receiver) {
      if (key === "destroy") return () => destruction ??= (async () => {
        closed = true;
        await queue;
        try { await Promise.all(pins.map(ino => base.forget(ino, 1))); }
        finally { await memory.destroy(); }
      })();
      if (["removeRecursive", "removeTree", "prepareTreeCleanup", "publishBatch", "link", "checkLink"].includes(String(key))) return undefined;
      const method = Reflect.get(target, key, receiver);
      if (typeof method !== "function") return method;
      return async (...args: unknown[]) => {
        if (closed) throw new FsError("EBADF");
        const prepare = queue.then(async () => {
          if (["lookup", "create", "mkdir", "symlink", "publish", "publishSymlink", "unlink", "rmdir", "rename"].includes(String(key))) {
            const options = args.at(-1) as FsOptions | undefined;
            await load(args[0] as FuseInode, args[1] as Uint8Array, options);
            if (key === "rename") await load(args[2] as FuseInode, args[3] as Uint8Array, options);
            if (key === "rmdir") {
              const entry = await memory.lookup(args[0] as FuseInode, args[1] as Uint8Array);
              try { await list(entry.ino, options); } finally { await memory.forget(entry.ino, 1); }
            }
          } else if (key === "opendir") await list(args[0] as FuseInode, args[1] as FsOptions | undefined);
        });
        queue = prepare.catch(() => {});
        await prepare;
        const result = await Reflect.apply(method, target, args);
        const capabilities = { recursiveRemoval: false, treeRemoval: false, treeCleanup: false };
        if (key === "lookup") {
          const entry = result as FuseEntry;
          return { ...entry, attr: { ...entry.attr, ...capabilities } };
        }
        if (key === "getattr") return { ...result as FuseStat, ...capabilities };
        return result;
      };
    }
  });
}
