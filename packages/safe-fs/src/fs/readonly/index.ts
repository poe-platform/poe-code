import { copyFuseStat } from "../fuse-stat.js";
import { registerFuseIdentity, resolveFuseIdentity } from "../fuse-identity.js";
import type { FuseFileSystem, FuseInode } from "../../contracts/fuse.js";
import { scopeFuseFileSystem } from "../fuse-scoped.js";
import { ACCESS_MODES } from "../../contracts/filesystem.js";
import { FsError } from "../../contracts/errors.js";
import { fuseAtomicInspections } from "../fuse-atomic.js";
import { budgetKey } from "../../platform/transport-budget.js";

export function createReadOnlyFuseFileSystem(backing: FuseFileSystem): FuseFileSystem {
    // Capture the core without unwrapping any existing budget/cancellation scope.
    const owned = scopeFuseFileSystem(backing, () => {}, new AbortController().signal);
    let closed = false;
    const refuseMutation = async (): Promise<never> => {
      if (closed) throw new FsError("EBADF");
      throw new FsError("EROFS");
    };
    const view: FuseFileSystem = {
      ...owned,
      get root() { return owned.root; },
      get pathLimits() { return owned.pathLimits; },
      destroy() { closed = true; return owned.destroy(); },
      async lookup(parent,name,options) { const entry=await owned.lookup(parent,name,options);return {...entry,attr:{...copyFuseStat(entry.attr),conditionalRemoval:false,treeRemoval:false,recursiveRemoval:false,snapshotRmdir:false,treeCleanup:false,anonymousFiles:false,atomicPublication:false,preserveIdentityPublication:false}}; },
      async getattr(ino,fh,options) { return {...copyFuseStat(await owned.getattr(ino,fh,options)),conditionalRemoval:false,treeRemoval:false,recursiveRemoval:false,snapshotRmdir:false,treeCleanup:false,anonymousFiles:false,atomicPublication:false,preserveIdentityPublication:false}; },
      ...(owned.statChild ? { async statChild(...args: Parameters<NonNullable<FuseFileSystem["statChild"]>>) {
        return {...copyFuseStat(await owned.statChild!(...args)),conditionalRemoval:false,treeRemoval:false,recursiveRemoval:false,snapshotRmdir:false,treeCleanup:false,anonymousFiles:false,atomicPublication:false,preserveIdentityPublication:false};
      } } : {}),
      ...(owned.statChildren ? { async statChildren(...args: Parameters<NonNullable<FuseFileSystem["statChildren"]>>) {
        return (await owned.statChildren!(...args)).map(stat => stat instanceof FsError ? stat : {...copyFuseStat(stat),conditionalRemoval:false,treeRemoval:false,recursiveRemoval:false,snapshotRmdir:false,treeCleanup:false,anonymousFiles:false,atomicPublication:false,preserveIdentityPublication:false});
      } } : {}),
      create: refuseMutation, createAnonymous: refuseMutation, mkdir: refuseMutation, unlink: refuseMutation, rmdir: refuseMutation, removeTree: refuseMutation, removeRecursive: refuseMutation,
      rename: refuseMutation, checkLink: refuseMutation, link: refuseMutation, symlink: refuseMutation, publish: refuseMutation, publishBatch: refuseMutation, publishSymlink: refuseMutation,
      trashPut: refuseMutation, trashRestore: refuseMutation,
      prepareTreeCleanup: refuseMutation,
      write: refuseMutation, append: refuseMutation, setattr: refuseMutation,
      async access(ino, mask, options) {
        if (closed) throw new FsError("EBADF");
        if (!Number.isInteger(mask) || mask < 0 || mask > 7) throw new FsError("EINVAL", { syscall: "access" });
        if ((mask & ACCESS_MODES.W_OK) !== 0) throw new FsError("EROFS", { syscall: "access" });
        return owned.access(ino, mask, options);
      },
      async open(ino, options = {}) {
        if (closed) throw new FsError("EBADF");
        if (!options || typeof options !== "object") throw new FsError("EINVAL", { syscall: "open" });
        const { access = "read" } = options;
        if (access !== "read" || Reflect.ownKeys(options).some(key => key !== "access" && key !== "special" && key !== "synchronization" && key !== "signal" && key !== "pathLimits" && key !== budgetKey)) {
          throw new FsError("EROFS", { syscall: "open" });
        }
        const { special, synchronization, signal, pathLimits } = options;
        const settings = {
          access,
          ...(special === undefined ? {} : { special }),
          ...(synchronization === undefined ? {} : { synchronization }),
          ...(signal === undefined ? {} : { signal }),
          ...(pathLimits === undefined ? {} : { pathLimits }),
          [budgetKey]: Reflect.get(options, budgetKey)
        };
        return owned.open(ino, settings);
      },
    };
    // Resolve aliases before rejecting writes: an outer device view can own the target.
    delete view.writeChild;
    const inspection = fuseAtomicInspections.get(owned);
    if (inspection) fuseAtomicInspections.set(view, {
      ...(inspection.hasChildren ? { hasChildren(ino: FuseInode, visible: (name: string) => boolean) {
        if (closed) throw new FsError("EBADF"); return inspection.hasChildren!(ino, visible);
      } } : {}),
      getattr(ino) { if (closed) throw new FsError("EBADF"); return {...copyFuseStat(inspection.getattr(ino)),conditionalRemoval:false,treeRemoval:false,recursiveRemoval:false,snapshotRmdir:false,treeCleanup:false,anonymousFiles:false,atomicPublication:false,preserveIdentityPublication:false}; },
      lookup(parent, name) { if (closed) throw new FsError("EBADF"); return inspection.lookup(parent, name); },
      matches(parent, name, ino) { if (closed) throw new FsError("EBADF"); return inspection.matches(parent, name, ino); },
    });
    registerFuseIdentity(view, (ino, options) => resolveFuseIdentity(owned, ino, options));
    view.sameInode = (ino, other, options) => owned.sameInode!(ino, other, options);
    return view;
}
