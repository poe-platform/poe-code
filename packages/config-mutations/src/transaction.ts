import {
  BytePath,
  FsError,
  type FuseAttributes,
  type FuseEntry,
  type FuseFileSystem,
  type FuseInode
} from "@poe-platform/safe-fs/contracts";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { createOverlayFuseFileSystem } from "@poe-platform/safe-fs/fs/overlay";
import { compareFuseInodes, removeFusePath } from "@poe-platform/safe-fs/runtime-core";
import { isNotFound } from "./fs-utils.js";

interface Slot {
  parent?: Slot;
  name: Uint8Array;
  ino?: FuseInode;
  base?: FuseInode;
  children: Map<string, Slot>;
  changed?: boolean;
  attributes?: FuseAttributes;
  ready?: Promise<void>;
}

/** An owning staging view. Commit and rollback use retained parent authority. */
export function createConfigTransaction(base: FuseFileSystem): {
  fs: FuseFileSystem;
  commit(): Promise<void>;
  destroy(): Promise<void>;
} {
  const upper = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ upper, lower: base });
  const root: Slot = {
    name: new Uint8Array(),
    ino: overlay.root,
    base: base.root,
    children: new Map()
  };
  const slots = new Map<FuseInode, Set<Slot>>([[overlay.root, new Set([root])]]);
  const pins = new Set<FuseInode>([overlay.root]);
  const basePins: FuseInode[] = [];
  const pending = new Set<Promise<unknown>>();
  let state: "staging" | "committing" | "closed" = "staging";
  let completion: Promise<void> | undefined;
  let destruction: Promise<void> | undefined;
  let cleanupFailure: { reason: unknown } | undefined;

  const directory = (ino: FuseInode): Slot => {
    const result = [...(slots.get(ino) ?? [])].find((slot) => slot.ino === ino);
    if (!result) throw new FsError("EBADF");
    return result;
  };
  const lookup = async (
    fs: FuseFileSystem,
    parent: FuseInode,
    name: Uint8Array
  ): Promise<FuseEntry | undefined> => {
    try {
      return await fs.lookup(parent, name);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  };
  const slotAt = async (
    parent: FuseInode,
    input: Uint8Array,
    observed?: FuseEntry
  ): Promise<Slot> => {
    const owner = directory(parent),
      name = new Uint8Array(input),
      key = Array.from(name).join(",");
    const prior = owner.children.get(key);
    if (prior) {
      await prior.ready;
      return prior;
    }
    const slot: Slot = { parent: owner, name, children: new Map() };
    owner.children.set(key, slot);
    slot.ready = (async () => {
      const baseParent = owner.changed ? undefined : owner.base;
      const original = baseParent === undefined ? undefined : await lookup(base, baseParent, name);
      if (original) basePins.push(original.ino);
      if (observed && baseParent !== undefined && !original) throw new FsError("EAGAIN");
      if (
        observed &&
        original &&
        (await compareFuseInodes(overlay, observed.ino, base, original.ino, {})) !== true
      ) {
        throw new FsError("EAGAIN");
      }
      slot.base = original?.ino;
    })();
    try {
      await slot.ready;
    } catch (error) {
      owner.children.delete(key);
      throw error;
    }
    return slot;
  };
  const remember = async (slot: Slot, entry: FuseEntry): Promise<void> => {
    slot.ino = entry.ino;
    let aliases = slots.get(entry.ino);
    if (!aliases) slots.set(entry.ino, (aliases = new Set()));
    aliases.add(slot);
    if (!pins.has(entry.ino)) {
      // A separate journal reference survives the caller's forget().
      const pin = await overlay.lookup(slot.parent!.ino!, slot.name);
      if (pin.ino !== entry.ino) {
        await overlay.forget(pin.ino, 1);
        throw new FsError("EAGAIN");
      }
      pins.add(entry.ino);
    }
  };
  const refresh = async (slot: Slot): Promise<void> => {
    const entry = await lookup(overlay, slot.parent!.ino!, slot.name);
    slot.ino = entry?.ino;
    if (entry) {
      try {
        await remember(slot, entry);
      } finally {
        await overlay.forget(entry.ino, 1);
      }
    }
  };
  const invoke = async (method: keyof FuseFileSystem, args: unknown[]): Promise<unknown> => {
    const changed: Slot[] = [];
    if (
      [
        "create",
        "mkdir",
        "symlink",
        "unlink",
        "rmdir",
        "removeRecursive",
        "removeTree",
        "publish",
        "publishSymlink",
        "rename"
      ].includes(method)
    ) {
      changed.push(await slotAt(args[0] as FuseInode, args[1] as Uint8Array));
      if (method === "rename")
        changed.push(await slotAt(args[2] as FuseInode, args[3] as Uint8Array));
      if (method === "publish" || method === "publishSymlink") {
        const options = args[3] as Parameters<NonNullable<FuseFileSystem["publish"]>>[3];
        if (options.backup) changed.push(await slotAt(options.backup.parent, options.backup.name));
        for (const binding of options.remove ?? [])
          changed.push(await slotAt(binding.parent, binding.name));
      }
    } else if (method === "link") {
      changed.push(await slotAt(args[1] as FuseInode, args[2] as Uint8Array));
    }
    const operation = overlay[method] as (...input: unknown[]) => Promise<unknown>;
    const result = await Reflect.apply(operation, overlay, args);
    if (method === "write" || method === "append" || method === "setattr") {
      for (const slot of slots.get(args[0] as FuseInode) ?? []) {
        if (slot.ino !== args[0]) continue;
        if (method === "setattr" && (args[1] as FuseAttributes).size === undefined) {
          slot.attributes = { ...slot.attributes, ...(args[1] as FuseAttributes) };
        } else slot.changed = true;
      }
    }
    for (const slot of changed) slot.changed = true;
    if (method === "lookup") {
      const entry = result as FuseEntry;
      try {
        await remember(await slotAt(args[0] as FuseInode, args[1] as Uint8Array, entry), entry);
      } catch (error) {
        await attemptCleanup(() => overlay.forget(entry.ino, 1));
        throw error;
      }
    }
    for (const slot of changed) await refresh(slot);
    return result;
  };
  const fs = new Proxy(overlay, {
    get(target, property, receiver) {
      if (property === "destroy") return destroy;
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (state !== "staging") return Promise.reject(new FsError("EBADF"));
        const result = invoke(property as keyof FuseFileSystem, args);
        pending.add(result);
        void result.then(
          () => pending.delete(result),
          () => pending.delete(result)
        );
        return result;
      };
    }
  });

  const remove = (parent: FuseInode, name: Uint8Array) =>
    removeFusePath(base, new BytePath(name), { root: parent, recursive: true, force: true });
  const attemptCleanup = async (operation: () => Promise<void>): Promise<void> => {
    try {
      await operation();
    } catch (error) {
      cleanupFailure ??= { reason: error };
    }
  };
  const retire = async (operations: (() => Promise<void>)[], failed: boolean): Promise<void> => {
    let first: { reason: unknown } | undefined;
    for (const operation of operations) {
      try {
        await operation();
      } catch (reason) {
        if (failed || first) cleanupFailure ??= { reason };
        first ??= { reason };
      }
    }
    if (!failed && first) throw first.reason;
  };
  const temporary = () =>
    new TextEncoder().encode(`.config-transaction-${globalThis.crypto.randomUUID()}`);

  // Copy only changed entries. Configuration files stream in bounded chunks;
  // symlinks are copied as links and never confer target authority.
  const copy = async (
    source: FuseFileSystem,
    ino: FuseInode,
    parent: FuseInode,
    name: Uint8Array
  ): Promise<void> => {
    const stat = await source.getattr(ino);
    if (stat.type === "symlink") {
      if (!base.symlink) throw new FsError("ENOTSUP");
      const entry = await base.symlink(parent, name, await source.readlink(ino));
      await base.forget(entry.ino, 1);
      return;
    }
    if (stat.type === "directory") {
      if (!base.mkdir) throw new FsError("ENOTSUP");
      const entry = await base.mkdir(parent, name, 0o700);
      let failed = false;
      try {
        const dh = await source.opendir(ino);
        let listingFailed = false;
        try {
          let offset = 0n;
          for (;;) {
            const page = await source.readdir(ino, dh, offset, 128);
            for (const item of page.entries) {
              const child = await source.lookup(ino, item.name);
              let childFailed = false;
              try {
                await copy(source, child.ino, entry.ino, item.name);
              } catch (error) {
                childFailed = true;
                throw error;
              } finally {
                await retire([() => source.forget(child.ino, 1)], childFailed);
              }
            }
            if (page.eof) break;
            offset = page.entries.at(-1)!.nextOffset;
          }
        } catch (error) {
          listingFailed = true;
          throw error;
        } finally {
          await retire([() => source.releasedir(ino, dh)], listingFailed);
        }
        if (stat.mode !== undefined) {
          if (!base.setattr) throw new FsError("ENOTSUP");
          await base.setattr(entry.ino, { mode: stat.mode & 0o7777 });
        }
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        await retire([() => base.forget(entry.ino, 1)], failed);
      }
      return;
    }
    if (stat.type !== "file" || !base.create || !base.write) throw new FsError("ENOTSUP");
    const fh = await source.open(ino, { access: "read" });
    let failed = false;
    try {
      const entry = await base.create(parent, name, {
        access: "write",
        flag: "wx",
        mode: (stat.mode ?? 0o600) & 0o7777
      });
      let writeFailed = false;
      try {
        for (let offset = 0n; ; ) {
          const chunk = await source.read(ino, fh, offset, 65536);
          if (!chunk.length) break;
          for (let position = 0; position < chunk.length; ) {
            const count = await base.write(entry.ino, entry.fh, offset, chunk.subarray(position));
            if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length - position)
              throw new FsError("EIO");
            offset += BigInt(count);
            position += count;
          }
        }
        await base.flush?.(entry.ino, entry.fh);
      } catch (error) {
        writeFailed = true;
        throw error;
      } finally {
        await retire(
          [() => base.release(entry.ino, entry.fh), () => base.forget(entry.ino, 1)],
          writeFailed
        );
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      await retire([() => source.release(ino, fh)], failed);
    }
  };

  const commitEntries = async (): Promise<void> => {
    const undo: (() => Promise<void>)[] = [];
    const garbage: { parent: FuseInode; name: Uint8Array }[] = [];
    const recovery = new Set<Uint8Array>();
    const visit = async (slot: Slot, parent: FuseInode): Promise<void> => {
      if (slot.changed) {
        if (!base.rename) throw new FsError("ENOTSUP");
        const original = await lookup(base, parent, slot.name);
        if (!original && slot.ino === undefined) return;
        let backup: Uint8Array | undefined;
        if (original) {
          backup = temporary();
          garbage.push({ parent, name: backup });
          let failed = false;
          try {
            await copy(base, original.ino, parent, backup);
          } catch (error) {
            failed = true;
            throw error;
          } finally {
            await retire([() => base.forget(original.ino, 1)], failed);
          }
        }
        const restore = async () => {
          if (backup) {
            try {
              const current = await lookup(base, parent, slot.name);
              if (current) {
                await base.forget(current.ino, 1);
                if (original?.attr.type === "directory" || current.attr.type === "directory")
                  await remove(parent, slot.name);
              }
              await base.rename!(parent, backup, parent, slot.name);
            } catch (error) {
              recovery.add(backup);
              throw error;
            }
          } else await remove(parent, slot.name);
        };
        if (slot.ino !== undefined) {
          const staged = temporary();
          garbage.push({ parent, name: staged });
          await copy(overlay, slot.ino, parent, staged);
          undo.push(restore);
          if (original && (original.attr.type === "directory"
            || (await overlay.getattr(slot.ino)).type === "directory"))
            await remove(parent, slot.name);
          await base.rename(parent, staged, parent, slot.name);
        } else {
          undo.push(restore);
          await remove(parent, slot.name);
        }
        return;
      }
      if (slot.base === undefined) return;
      if (slot.attributes) {
        if (!base.setattr) throw new FsError("ENOTSUP");
        const original = await base.getattr(slot.base);
        const previous: FuseAttributes = {};
        for (const key of Object.keys(slot.attributes) as (keyof FuseAttributes)[]) {
          const value = original[key as keyof typeof original];
          Object.assign(previous, {
            [key]: key === "mode" && typeof value === "number" ? value & 0o7777 : value
          });
        }
        undo.push(async () => {
          await base.setattr!(slot.base!, previous);
        });
        await base.setattr(slot.base, slot.attributes);
      }
      for (const child of slot.children.values()) await visit(child, slot.base);
    };
    try {
      await visit(root, base.root);
    } catch (error) {
      for (const restore of undo.reverse()) await attemptCleanup(restore);
      throw error;
    } finally {
      for (const item of garbage.reverse())
        if (!recovery.has(item.name)) await attemptCleanup(() => remove(item.parent, item.name));
    }
  };

  function commit(): Promise<void> {
    if (completion) return completion;
    if (state !== "staging") return Promise.reject(new FsError("EBADF"));
    state = "committing";
    completion = (async () => {
      await Promise.all([...pending]);
      await commitEntries();
    })();
    return completion;
  }
  function destroy(): Promise<void> {
    if (destruction) return destruction;
    state = "closed";
    destruction = (async () => {
      await completion?.catch(() => undefined);
      await Promise.allSettled([...pending]);
      await attemptCleanup(() => overlay.destroy());
      await attemptCleanup(() => upper.destroy());
      for (const ino of basePins.reverse()) await attemptCleanup(() => base.forget(ino, 1));
      slots.clear();
      pins.clear();
      root.children.clear();
      if (cleanupFailure) throw cleanupFailure.reason;
    })();
    return destruction;
  }
  return { fs, commit, destroy };
}
