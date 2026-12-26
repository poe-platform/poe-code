import { registerFuseIdentity, resolveFuseIdentity } from "./fuse-identity.js";
import { validateSearchCandidates, validateSearchQuery } from "./fuse-search.js";
import { inheritFuseRuntimeIdentity } from "./fuse-runtime-identity.js";
import type { FsOptions } from "../contracts/filesystem.js";
import type { FuseBatchFile, FuseEntry, FuseDirectoryHandle, FuseFileHandle, FuseFileSystem, FuseInode, FusePublicationBackup, FuseMutationOptions, FuseAncestorBinding, FuseOpenOptions, FuseStat, FuseModeRestore, FuseReleaseOptions } from "../contracts/fuse.js";
import { FsError } from "../contracts/errors.js";
import { composeAbortSignals } from "../contracts/abort.js";
import { fuseAtomicInspections, fuseQuotaCensus, fuseQuotaCensuses, registerFuseCensus } from "./fuse-atomic.js";
import { runScopedTransportBudget } from "#safe-fs-platform";
import { budgetKey, hasRegisteredS3FileSystem, scopeTransportOptions } from "../platform/transport-budget.js";

/** Borrow the backing core and own only this invocation's references and handles.
 * Cleanup remains available after cancellation or budget exhaustion. Writable
 * roots borrow caller-held inodes and ancestor bindings; reads keep the full
 * namespace while mutation authority descends only through these roots. */
export function scopeFuseFileSystem(fuse: FuseFileSystem, charge: () => void, signal: AbortSignal,
  options: { readonly creationMask?: number; readonly maxPathComponents?: number; readonly writableRoots?: readonly { readonly ino: FuseInode; readonly ancestors: readonly FuseAncestorBinding[] }[] } = {}): FuseFileSystem {
  const { creationMask, maxPathComponents } = options;
  const writeRoots = options.writableRoots === undefined ? undefined : new Map(options.writableRoots.map(root =>
    [root.ino, root.ancestors.map(binding => ({ ...binding, name: binding.name.slice() }))]));
  const writable = new Map(writeRoots);
  const borrowedWriteAuthority = new Set([...writeRoots ?? []].flatMap(([ino, ancestors]) =>
    [ino, ...ancestors.flatMap(binding => [binding.parent, binding.ino])]));
  const writeOptions = <Options extends FuseMutationOptions>(ino: FuseInode, controls: Options): Options => {
    if (writeRoots === undefined) return controls;
    const ancestors = writable.get(ino);
    if (ancestors === undefined) throw new FsError("EACCES", { message: "inode is outside writable roots" });
    return { ...controls, ancestors: [...controls.ancestors ?? [], ...ancestors] };
  };
  const backupOptions = <Options extends FuseMutationOptions & { readonly backup?: FusePublicationBackup }>(controls: Options): Options => {
    const backup = controls.backup;
    if (!backup) return controls;
    assertInode(backup.parent);
    for (const binding of backup.ancestors ?? []) { assertInode(binding.parent); assertInode(binding.ino); }
    for (const binding of backup.entries ?? []) assertInode(binding.parent);
    return { ...controls, backup: writeOptions(backup.parent, backup) };
  };
  const inheritWriteAuthority = (entry: FuseEntry, parent: FuseInode, name?: Uint8Array): void => {
    if (writeRoots === undefined || writeRoots.has(entry.ino)) return;
    const ancestors = writable.get(parent);
    if (ancestors !== undefined) writable.set(entry.ino, name === undefined ? ancestors :
      [...ancestors, { parent, name: name.slice(), ino: entry.ino }]);
  };
  const scopedStat = (ino: FuseInode, stat: FuseStat): FuseStat => {
    if (writeRoots === undefined) return stat;
    const ancestors = writable.get(ino);
    if (ancestors === undefined) return {
      ...stat, conditionalRemoval: false, treeRemoval: false, recursiveRemoval: false, treeCleanup: false, anonymousFiles: false, atomicPublication: false, preserveIdentityPublication: false,
    };
    return ancestors.length && !fuseAtomicInspections.has(fuse) ? { ...stat, conditionalRemoval: false } : stat;
  };
  if (maxPathComponents !== undefined && maxPathComponents !== Infinity
    && (!Number.isSafeInteger(maxPathComponents) || maxPathComponents < 0)) throw new RangeError("maxPathComponents must be a nonnegative safe integer or Infinity");
  if (creationMask !== undefined && (!Number.isInteger(creationMask) || creationMask < 0 || creationMask > 0o777)) throw new RangeError("creationMask must be a permission mask between 0 and 0777");
  const creationOptions = <Options extends FsOptions & { readonly mode?: number; readonly preserveIdentity?: boolean }>(settings: Options, directory = false): Options => {
    if (creationMask === undefined || settings.preserveIdentity && settings.mode === undefined) return settings;
    const mode = settings.mode ?? (directory ? 0o777 : 0o666);
    if (!Number.isSafeInteger(mode) || mode < 0 || mode > 0o7777) throw new FsError("EINVAL");
    return settings.mode === undefined ? { ...settings, mode: mode & ~creationMask } : settings;
  };
  const assertOpen = (settings?: FsOptions): void => {
    settings?.signal?.throwIfAborted();
    signal.throwIfAborted();
  };
  const admit = (settings?: FsOptions): void => { assertOpen(settings); charge(); };
  const lookups = new Map<FuseInode, number>();
  const borrowedBoundaries = new Map<FuseInode, number>();
  const entryBoundaries = new Map<FuseInode, Set<FuseInode>>();
  const inodePending = new Map<FuseInode, number>();
  const handles = new Map<FuseFileHandle, { ino: FuseInode; pending: Set<Promise<unknown>>; writable: boolean }>();
  const directories = new Map<FuseDirectoryHandle, { ino: FuseInode; pending: Set<Promise<unknown>>; queue: Promise<void>; cursor?: { offset: bigint; anchor: bigint; distance: bigint; power: bigint } }>();
  const opens = new Map<FuseInode, number>();
  const pending = new Set<Promise<unknown>>();
  const modeRestores = new Set<FuseModeRestore>();
  let cleanupFailure: { reason: unknown } | undefined;
  const recordCleanupFailure = (reason: unknown): void => { cleanupFailure ??= { reason }; };
  const publications = new Set<AbortController>();
  let closed = false;
  let destroying: Promise<void> | undefined;
  const track = <Value>(operation: () => Promise<Value>): Promise<Value> => {
    if (closed) return Promise.reject(new FsError("EBADF"));
    let resolve!: (value: Value | PromiseLike<Value>) => void;
    let reject!: (reason: unknown) => void;
    const result = new Promise<Value>((accept, refuse) => { resolve = accept; reject = refuse; });
    pending.add(result);
    void result.then(() => pending.delete(result), () => pending.delete(result));
    try { resolve(operation()); } catch (error) { reject(error); }
    return result;
  };
  const assertInode = (ino: FuseInode): void => {
    if (ino !== fuse.root && !lookups.has(ino) && !opens.has(ino) && !borrowedBoundaries.has(ino) && !borrowedWriteAuthority.has(ino)) throw new FsError("EBADF");
  };
  const assertHandle = (ino: FuseInode, fh: FuseFileHandle): void => {
    if (!handles.has(fh) || handles.get(fh)?.ino !== ino) throw new FsError("EBADF");
  };
  const retireBoundaries = (ino: FuseInode): void => {
    if (lookups.has(ino) || opens.has(ino) || inodePending.has(ino) || borrowedBoundaries.has(ino)) return;
    if (!writeRoots?.has(ino)) writable.delete(ino);
    const boundaries = entryBoundaries.get(ino);
    entryBoundaries.delete(ino);
    for (const boundary of boundaries ?? []) {
      const remaining = borrowedBoundaries.get(boundary)! - 1;
      if (remaining) borrowedBoundaries.set(boundary, remaining); else borrowedBoundaries.delete(boundary);
      retireBoundaries(boundary);
    }
  };
  const onInode = async <Value>(ino: FuseInode, operation: () => Promise<Value>): Promise<Value> => {
    inodePending.set(ino, (inodePending.get(ino) ?? 0) + 1);
    try { return await operation(); }
    finally {
      const remaining = inodePending.get(ino)! - 1;
      if (remaining) inodePending.set(ino, remaining); else inodePending.delete(ino);
      retireBoundaries(ino);
    }
  };
  const onHandle = async <Value>(ino: FuseInode, fh: FuseFileHandle, operation: () => Promise<Value>): Promise<Value> => {
    assertHandle(ino, fh);
    const held = handles.get(fh)!;
    let settle!: () => void;
    const marker = new Promise<void>(resolve => { settle = resolve; });
    held.pending.add(marker);
    try { return await onInode(ino, operation); }
    finally { held.pending.delete(marker); settle(); }
  };
  const forget = async (ino: FuseInode, count: number): Promise<void> => {
    assertInode(ino);
    const owned = lookups.get(ino) ?? 0;
    if (!Number.isSafeInteger(count) || count < 0 || count > owned) throw new FsError("EINVAL");
    if (!count) return;
    if (count === owned) lookups.delete(ino);
    else lookups.set(ino, owned - count);
    await onInode(ino, () => fuse.forget(ino, count));
  };
  const retireHandle = (ino: FuseInode, admitted: Promise<unknown>[], retire: () => Promise<void>): Promise<void> => {
    const cleanup = onInode(ino, async () => { await Promise.allSettled(admitted); await retire(); });
    if (!admitted.length) return cleanup;
    // A provider callback may await its own release. Transfer cleanup to the
    // scope so release can resolve while the admitted borrower still runs.
    pending.add(cleanup);
    void cleanup.then(() => pending.delete(cleanup), reason => {
      recordCleanupFailure(reason);
      pending.delete(cleanup);
    });
    return Promise.resolve();
  };
  const release = async (ino: FuseInode, fh: FuseFileHandle, options?: FuseReleaseOptions): Promise<void> => {
    assertHandle(ino, fh);
    const admitted = [...handles.get(fh)!.pending];
    handles.delete(fh);
    const remaining = opens.get(ino)! - 1;
    if (remaining) opens.set(ino, remaining);
    else opens.delete(ino);
    await retireHandle(ino, admitted, () => fuse.release(ino, fh, options));
  };
  const releaseDirectory = async (ino: FuseInode, dh: FuseDirectoryHandle): Promise<void> => {
    const held = directories.get(dh);
    if (!held || held.ino !== ino) throw new FsError("EBADF");
    directories.delete(dh);
    const remaining = opens.get(ino)! - 1;
    if (remaining) opens.set(ino, remaining);
    else opens.delete(ino);
    await retireHandle(ino, [...held.pending], () => fuse.releasedir(ino, dh));
  };
  const directoryOptions = (settings: FsOptions = {}): FsOptions => {
    if (closed) throw new FsError("EBADF");
    const { signal, pathLimits } = settings;
    return { ...(settings.removal === undefined ? {} : { removal: settings.removal }), [budgetKey]: Reflect.get(settings, budgetKey), [fuseQuotaCensus]: Reflect.get(settings, fuseQuotaCensus), ...(signal === undefined ? {} : { signal }), ...(pathLimits === undefined ? {} : { pathLimits: { ...pathLimits } }) } as FsOptions;
  };
  const invoke = async <Value>(settings: FuseMutationOptions | undefined,
    operation: (controls: FsOptions) => Promise<Value>, cleanup?: (value: Value) => Promise<void>, preserveReceipt = false): Promise<Value> => {
    if (closed) throw new FsError("EBADF");
    // Native AbortSignal.any cannot detach per-call dependencies when the operation settles.
    const combined = settings?.signal && settings.signal !== signal
      ? composeAbortSignals([signal, settings.signal]) : undefined;
    try {
      const controls = { ...settings, signal: combined?.signal ?? signal };
      controls.signal.throwIfAborted();
      if (controls.ancestors !== undefined && !Array.isArray(controls.ancestors)) throw new FsError("EINVAL");
      if (controls.entries !== undefined && !Array.isArray(controls.entries)) throw new FsError("EINVAL");
      for (const binding of controls.entries ?? []) assertInode(binding.parent);
      for (const binding of controls.ancestors ?? []) { assertInode(binding.parent); assertInode(binding.ino); }
      admit(controls);
      assertOpen(controls);
      return await track(async () => {
        let acquired = false;
        let value!: Value;
        try {
          assertOpen(controls);
          value = await (hasRegisteredS3FileSystem
            ? runScopedTransportBudget(admit, () => operation(scopeTransportOptions(controls, admit, 1)))
            : operation(controls));
          acquired = true;
          if (!preserveReceipt) assertOpen(controls);
          if (closed && cleanup) throw new FsError("EBADF");
          return value;
        } catch (error) {
          if (acquired && cleanup) {
            try { await cleanup(value); } catch (reason) { recordCleanupFailure(reason); }
          }
          if (!preserveReceipt) assertOpen(controls);
          throw error;
        }
      });
    } finally { combined?.dispose(); }
  };
  const retainEntry = <Entry extends FuseEntry>(entry: Entry): Entry => {
      lookups.set(entry.ino, (lookups.get(entry.ino) ?? 0) + 1);
      const boundary = entry.boundary === entry.ino || entry.boundary === fuse.root ? undefined : entry.boundary;
      if (boundary !== undefined) {
        const boundaries = entryBoundaries.get(entry.ino) ?? new Set<FuseInode>();
        if (!boundaries.has(boundary)) borrowedBoundaries.set(boundary, (borrowedBoundaries.get(boundary) ?? 0) + 1);
        boundaries.add(boundary);
        entryBoundaries.set(entry.ino, boundaries);
      }
    return entry;
  };
  const dispatch = <Args extends unknown[], Value>(method: (...args: Args) => Promise<Value>, controls: FsOptions, ...args: Args): Promise<Value> => {
    // Resolving a backend method can execute a getter that cancels this scope.
    assertOpen(controls);
    return Reflect.apply(method, fuse, args) as Promise<Value>;
  };
  const scoped: FuseFileSystem = {
    get root() { return fuse.root; },
    destroy() {
      if (destroying) return destroying;
      closed = true;
      for (const controller of publications) controller.abort(new FsError("EBADF"));
      return destroying = Promise.resolve().then(async () => {
        while (pending.size) await Promise.allSettled([...pending]);
        await Promise.all([...handles].map(([fh, held]) => release(held.ino, fh, { discard: true }).catch(recordCleanupFailure)));
        await Promise.all([...directories].map(([dh, held]) => releaseDirectory(held.ino, dh).catch(recordCleanupFailure)));
        await Promise.all([...modeRestores].map(lease => lease.restore().catch(recordCleanupFailure)));
        await Promise.all([...lookups].map(([ino, count]) => forget(ino, count).catch(recordCleanupFailure)));
        if (cleanupFailure) throw cleanupFailure.reason;
      });
    },
    get pathLimits() {
      return {
        ...fuse.pathLimits,
        maxPathComponents: Math.min(fuse.pathLimits?.maxPathComponents ?? Infinity, maxPathComponents ?? Infinity),
      };
    },
    lookup: (parent, name, settings) => invoke(settings, controls => onInode(parent, async () => {
      assertInode(parent);
      const entry = await dispatch(fuse.lookup!, controls, parent, name, controls);
      retainEntry(entry);
      inheritWriteAuthority(entry, parent, name);
      return { ...entry, attr: scopedStat(entry.ino, entry.attr) };
    }), entry => forget(entry.ino, 1)),
    create: async (parent, name, settings) => invoke(settings, controls => onInode(parent, async () => {
      assertInode(parent);
      if (settings.synchronization !== undefined && settings.synchronization !== "data" && settings.synchronization !== "all") throw new FsError("EINVAL");
      if (settings.synchronization !== undefined && !fuse.fsync) throw new FsError("ENOTSUP");
      if (settings.writeOperation !== undefined) {
        if (settings.writeOperation !== "write" && settings.writeOperation !== "append") throw new FsError("EINVAL");
        if (!fuse[settings.writeOperation]) throw new FsError("ENOTSUP");
      }
      if (!fuse.create) throw new FsError("ENOTSUP");
      const selected = settings.mode === undefined && creationMask !== undefined && (await dispatch(fuse.getattr, controls, parent, undefined, directoryOptions(controls))).permissions === false
        ? { ...settings, ...controls } : creationOptions({ ...settings, ...controls });
      const entry = retainEntry(await dispatch(fuse.create!, controls, parent, name, writeOptions(parent, selected)));
      inheritWriteAuthority(entry, parent, name);
      handles.set(entry.fh, { ino: entry.ino, pending: new Set(), writable: true });
      opens.set(entry.ino, (opens.get(entry.ino) ?? 0) + 1);
      return entry;
    }), async entry => {
      const results = await Promise.allSettled([entry.cleanup?.remove(), release(entry.ino, entry.fh, { discard: true }), forget(entry.ino, 1)]);
      const failure = results.find(result => result.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
    }, true),
    createAnonymous: async (parent, mode, settings) => {
      const selected = creationOptions({ ...settings, mode });
      return invoke(selected, controls => onInode(parent, async () => {
        assertInode(parent);
        if (!fuse.createAnonymous) throw new FsError("ENOTSUP");
        const entry = retainEntry(await dispatch(fuse.createAnonymous!, controls, parent, selected.mode, writeOptions(parent, controls)));
        inheritWriteAuthority(entry, parent);
        handles.set(entry.fh, { ino: entry.ino, pending: new Set(), writable: true });
        opens.set(entry.ino, (opens.get(entry.ino) ?? 0) + 1);
        return entry;
      }), async entry => {
        const results = await Promise.allSettled([release(entry.ino, entry.fh, { discard: true }), forget(entry.ino, 1)]);
        const failure = results.find(result => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      }, true);
    },
    mkdir: (parent, name, mode, settings) => invoke(settings, controls => onInode(parent, async () => {
      assertInode(parent);
      if (!fuse.mkdir) throw new FsError("ENOTSUP");
      const selected = creationOptions({ ...controls, ...(mode === undefined ? {} : { mode }) }, true);
      const entry = retainEntry(await dispatch(fuse.mkdir!, controls, parent, name, selected.mode, writeOptions(parent, selected)));
      inheritWriteAuthority(entry, parent, name);
      if (!entry.modeRestore) return entry;
      const backing = entry.modeRestore;
      let restoring: Promise<void> | undefined;
      const modeRestore: FuseModeRestore = { restore() {
        return restoring ??= Promise.resolve().then(() => backing.restore()).finally(() => { modeRestores.delete(modeRestore); });
      } };
      modeRestores.add(modeRestore);
      return { ...entry, modeRestore };
    }), async entry => {
      const restored = await Promise.allSettled([entry.modeRestore?.restore()]);
      const results = [...restored, ...await Promise.allSettled([entry.cleanup?.remove(), forget(entry.ino, 1)])];
      const failure = results.find(result => result.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
    }, true),
    symlink: (parent, name, target, settings) => invoke(settings, controls => onInode(parent, async () => {
      assertInode(parent);
      if (!fuse.symlink) throw new FsError("ENOTSUP");
      const entry = retainEntry(await dispatch(fuse.symlink!, controls, parent, name, target, writeOptions(parent, controls)));
      inheritWriteAuthority(entry, parent, name); return entry;
    }), entry => forget(entry.ino, 1), true),
    publish: async (parent, name, source, settings) => {
      const controller = new AbortController();
      const cancellation = settings.signal ? composeAbortSignals([settings.signal, controller.signal]) : undefined;
      publications.add(controller);
      try {
        return await invoke({ ...settings, signal: cancellation?.signal ?? controller.signal }, controls => onInode(parent, async () => {
          assertInode(parent);
          const removalGuards = (settings.remove ?? []).flatMap(binding => {
            assertInode(binding.parent); return writeOptions(binding.parent, { ...settings, ...controls }).ancestors ?? [];
          });
          if (!fuse.publish) throw new FsError("ENOTSUP");
          const creation = settings.mode === undefined && !settings.preserveIdentity && creationMask !== undefined && (await dispatch(fuse.getattr, controls, parent, undefined, directoryOptions(controls))).permissions === false
            ? { ...settings, ...controls } : creationOptions({ ...settings, ...controls });
          const selected = writeOptions(parent, { ...creation, ancestors: [...(settings.ancestors ?? []), ...removalGuards] });
          const entry = retainEntry(await dispatch(fuse.publish!, controls, parent, name, source, backupOptions(selected)));
          inheritWriteAuthority(entry, parent, name); return entry;
        }), async entry => {
          const results = await Promise.allSettled([entry.cleanup?.remove(), forget(entry.ino, 1)]);
          const failure = results.find(result => result.status === "rejected");
          if (failure?.status === "rejected") throw failure.reason;
        }, true);
      } finally { publications.delete(controller); cancellation?.dispose(); }
    },
    publishBatch: async (files, settings = {}) => {
      if (!Array.isArray(files)) throw new FsError("EINVAL");
      files = Array.from(files, (file: FuseBatchFile) => {
        if (!file || !(file.name instanceof Uint8Array)) throw new FsError("EINVAL");
        return { ...file, name: file.name.slice() };
      });
      const controller = new AbortController();
      const cancellation = settings.signal ? composeAbortSignals([settings.signal, controller.signal]) : undefined;
      publications.add(controller);
      try {
        return await invoke({ ...settings, signal: cancellation?.signal ?? controller.signal }, async controls => {
          if (!fuse.publishBatch) throw new FsError("ENOTSUP");
          let selected: FuseMutationOptions = { ...controls };
          for (const key of ["entries", "ancestors"] as const) {
            const bindings = settings[key];
            if (bindings) selected = { ...selected, [key]: bindings.map(binding => {
              if (!(binding.name instanceof Uint8Array)) throw new FsError("EINVAL");
              return { ...binding, name: binding.name.slice() };
            }) };
          }
          const parents = new Set(files.map((file: FuseBatchFile) => file.parent));
          for (const parent of parents) { assertInode(parent); selected = writeOptions(parent, selected); }
          for (const parent of parents) inodePending.set(parent, (inodePending.get(parent) ?? 0) + 1);
          try {
            const prepared = [];
            for (const file of files) {
              const creation = file.mode === undefined && creationMask !== undefined
                && (await dispatch(fuse.getattr, controls, file.parent, undefined, directoryOptions(controls))).permissions === false
                ? file : creationOptions(file);
              prepared.push(creation);
            }
            const entries = (await dispatch(fuse.publishBatch, controls, prepared, selected)).map(retainEntry);
            for (let index = 0; index < entries.length; index++) inheritWriteAuthority(entries[index]!, files[index]!.parent, files[index]!.name);
            return entries;
          } finally {
            for (const parent of parents) {
              const remaining = inodePending.get(parent)! - 1;
              if (remaining) inodePending.set(parent, remaining); else inodePending.delete(parent);
              retireBoundaries(parent);
            }
          }
        }, async entries => {
          const results = await Promise.allSettled(entries.map(entry => forget(entry.ino, 1)));
          const failure = results.find(result => result.status === "rejected");
          if (failure?.status === "rejected") throw failure.reason;
        }, true);
      } finally { publications.delete(controller); cancellation?.dispose(); }
    },
    publishSymlink: (parent, name, target, settings) => invoke(settings, controls => onInode(parent, async () => {
      assertInode(parent);
      if (!fuse.publishSymlink) throw new FsError("ENOTSUP");
      const entry = retainEntry(await dispatch(fuse.publishSymlink!, controls, parent, name, target, backupOptions(writeOptions(parent, { ...settings, ...controls }))));
      inheritWriteAuthority(entry, parent, name); return entry;
    }), entry => forget(entry.ino, 1), true),
    unlink: (parent, name, settings) => invoke(settings, controls => onInode(parent, async () => {
      assertInode(parent);
      if (!fuse.unlink) throw new FsError("ENOTSUP");
      return dispatch(fuse.unlink!, controls, parent, name, writeOptions(parent, { ...settings, ...controls }));
    }), undefined, true),
    rmdir: (parent, name, settings) => invoke(settings, controls => onInode(parent, async () => {
      assertInode(parent);
      if (!fuse.rmdir) throw new FsError("ENOTSUP");
      return dispatch(fuse.rmdir!, controls, parent, name, writeOptions(parent, { ...settings, ...controls }));
    }), undefined, true),
    trashPut: (parent, name, settings) => invoke(settings, controls => onInode(parent, async () => {
      assertInode(parent);
      if (!fuse.trashPut) throw new FsError("ENOTSUP");
      await dispatch(fuse.trashPut!, controls, parent, name, writeOptions(parent, controls));
    }), undefined, true),
    trashList: (directory, settings) => invoke(settings, controls => onInode(directory, async () => {
      assertInode(directory);
      if (!fuse.trashList) throw new FsError("ENOTSUP");
      return dispatch(fuse.trashList!, controls, directory, controls);
    })),
    trashRestore: (directory, item, settings) => invoke(settings, controls => onInode(directory, async () => {
      assertInode(directory);
      if (!fuse.trashRestore) throw new FsError("ENOTSUP");
      if (writeRoots !== undefined) throw new FsError("ENOTSUP", { message: "trash restore cannot be confined to writable roots" });
      await dispatch(fuse.trashRestore!, controls, directory, item, controls);
    }), undefined, true),
    checkEntries: settings => invoke(settings, controls => {
      if (!fuse.checkEntries) throw new FsError("ENOTSUP");
      return dispatch(fuse.checkEntries!, controls, controls);
    }),
    checkTreeCleanup: (cleanup, ino, settings) => invoke(settings, controls => onInode(ino, async () => {
      assertInode(ino);
      if (!fuse.checkTreeCleanup) throw new FsError("ENOTSUP");
      await dispatch(fuse.checkTreeCleanup!, controls, cleanup, ino, controls);
    })),
    prepareTreeCleanup: (parent, name, ino, settings) => invoke(settings, controls => onInode(parent, () => onInode(ino, async () => {
      assertInode(parent); assertInode(ino);
      if (!fuse.prepareTreeCleanup) throw new FsError("ENOTSUP");
      return dispatch(fuse.prepareTreeCleanup!, controls, parent, name, ino, writeOptions(parent, controls));
    })), cleanup => cleanup.remove()),
    removeTree: (parent, name, settings) => invoke(settings, controls => onInode(parent, async () => {
      assertInode(parent);
      if (!fuse.removeTree) throw new FsError("ENOTSUP");
      await dispatch(fuse.removeTree!, controls, parent, name, writeOptions(parent, { ...settings, ...controls }));
    }), undefined, true),
    removeRecursive: (parent, name, settings) => invoke(settings, controls => onInode(parent, async () => {
      assertInode(parent);
      if (!fuse.removeRecursive) throw new FsError("ENOTSUP");
      await dispatch(fuse.removeRecursive, controls, parent, name, writeOptions(parent, { ...settings, ...controls }));
    }), undefined, true),
    rename: (parent, name, destination, newName, settings) => invoke(settings, controls => {
      assertInode(parent); assertInode(destination);
      if (!fuse.rename) throw new FsError("ENOTSUP");
      return onInode(parent, () => onInode(destination, () => dispatch(fuse.rename!, controls, parent, name, destination, newName, writeOptions(parent, writeOptions(destination, controls)))));
    }, undefined, true),
    checkLink: (sourceParent, sourceName, targetParent, targetName, settings) => invoke(settings, controls => {
      assertInode(sourceParent); assertInode(targetParent);
      writeOptions(sourceParent, controls); writeOptions(targetParent, controls);
      if (!fuse.checkLink) throw new FsError("ENOTSUP");
      return onInode(sourceParent, () => onInode(targetParent,
        () => dispatch(fuse.checkLink!, controls, sourceParent, sourceName, targetParent, targetName, controls)));
    }),
    link: (ino, parent, name, settings) => invoke(settings, controls => {
      assertInode(ino); assertInode(parent);
      if (!fuse.link) throw new FsError("ENOTSUP");
      return onInode(ino, () => onInode(parent, async () => {
        const entry = retainEntry(await dispatch(fuse.link!, controls, ino, parent, name, backupOptions(writeOptions(ino, writeOptions(parent, { ...settings, ...controls })))));
        inheritWriteAuthority(entry, parent, name); return entry;
      }));
    }, entry => forget(entry.ino, 1), true),
    getattr: (ino, fh, settings) => invoke(settings, controls => {
      if (fh === undefined) assertInode(ino); else assertHandle(ino, fh);
      const read = async () => scopedStat(ino, await dispatch(fuse.getattr!, controls, ino, fh, controls));
      return fh === undefined ? onInode(ino, read) : onHandle(ino, fh, read);
    }),
    getxattr: (ino, name, settings) => invoke(settings, controls => {
      assertInode(ino);
      if (!fuse.getxattr) throw new FsError("ENOTSUP");
      return onInode(ino, () => dispatch(fuse.getxattr!, controls, ino, name, controls));
    }),
    listxattr: (ino, settings) => invoke(settings, controls => {
      assertInode(ino);
      if (!fuse.listxattr) throw new FsError("ENOTSUP");
      return onInode(ino, () => dispatch(fuse.listxattr!, controls, ino, controls));
    }),
    setIoFlags: (ino, fh, flags, settings) => invoke(settings, controls => {
      if (!fuse.setIoFlags) throw new FsError("ENOTSUP");
      return onHandle(ino, fh, () => dispatch(fuse.setIoFlags!, controls, ino, fh, flags, controls));
    }),
    getlk: (ino, fh, owner, lock, settings) => invoke(settings, controls => {
      if (!fuse.getlk || !fuse.setlk || !fuse.releaseLocks) throw new FsError("ENOTSUP");
      return onHandle(ino, fh, () => dispatch(fuse.getlk!, controls, ino, fh, owner, lock, controls));
    }),
    setlk: (ino, fh, owner, lock, settings) => invoke(settings, controls => {
      if (!fuse.getlk || !fuse.setlk || !fuse.releaseLocks) throw new FsError("ENOTSUP");
      return onHandle(ino, fh, () => {
        if (lock.type === "write" && !handles.get(fh)!.writable) throw new FsError("EBADF");
        return dispatch(fuse.setlk!, controls, ino, fh, owner, lock, controls);
      });
    }),
    releaseLocks: (ino, fh, owner) => track(() => onHandle(ino, fh, async () => {
      await fuse.releaseLocks?.(ino, fh, owner);
    })),
    ioctl: (ino, fh, operation, input, settings) => invoke(settings, controls => {
      if (!fuse.ioctl) throw new FsError("ENOTSUP");
      return onHandle(ino, fh, () => dispatch(fuse.ioctl!, controls, ino, fh, operation, input, controls));
    }),
    getpath: (ino, settings) => invoke(settings, controls => {
      assertInode(ino);
      if (!fuse.getpath) throw new FsError("ENOTSUP");
      return onInode(ino, () => dispatch(fuse.getpath!, controls, ino, controls));
    }),
    access: (ino, mask, settings) => invoke(settings, controls => {
      assertInode(ino);
      if (settings?.synchronization !== undefined) {
        if (settings.synchronization !== "data" && settings.synchronization !== "all") throw new FsError("EINVAL");
        if (!fuse.fsync) throw new FsError("ENOTSUP");
      }
      return onInode(ino, () => dispatch(fuse.access!, controls, ino, mask, controls));
    }),
    statChild: (parent, name, settings) => invoke(settings, controls => onInode(parent, () => {
      assertInode(parent);
      if (writeRoots !== undefined || !fuse.statChild) throw new FsError("ENOTSUP");
      return dispatch(fuse.statChild, controls, parent, name, controls);
    })),
    statChildren: (parent, names, settings) => invoke(settings, controls => onInode(parent, () => {
      assertInode(parent);
      if (writeRoots !== undefined || !fuse.statChildren) throw new FsError("ENOTSUP");
      return dispatch(fuse.statChildren, controls, parent, names, controls);
    })),
    readdirChild: (parent, name, maxEntries, settings) => invoke(settings, controls => onInode(parent, () => {
      assertInode(parent);
      if (!fuse.readdirChild) throw new FsError("ENOTSUP");
      return dispatch(fuse.readdirChild, controls, parent, name, maxEntries, controls);
    })),
    scanTree: (ino, maxEntries, maxDepth, settings) => invoke(settings, controls => onInode(ino, () => {
      assertInode(ino);
      if (!fuse.scanTree) throw new FsError("ENOTSUP");
      return dispatch(fuse.scanTree, controls, ino, maxEntries, maxDepth, { ...controls, ...(settings?.exclude === undefined ? {} : { exclude: settings.exclude }), ...(settings?.stat === undefined ? {} : { stat: settings.stat }) });
    })),
    searchCandidates: (ino, query, settings) => invoke(settings, controls => onInode(ino, async () => {
      assertInode(ino);
      validateSearchQuery(query);
      if (!fuse.searchCandidates) throw new FsError("ENOTSUP");
      const result = await dispatch(fuse.searchCandidates, controls, ino, query, controls);
      validateSearchCandidates(result, query.limit, controls);
      return result;
    })),
    readAll: (ino, maxBytes, settings) => invoke(settings, controls => onInode(ino, () => {
      assertInode(ino);
      if (!fuse.readAll) throw new FsError("ENOTSUP");
      return dispatch(fuse.readAll, controls, ino, maxBytes, controls);
    })),
    writeChild: (parent, name, bytes, settings = {}) => invoke(settings, controls => onInode(parent, async () => {
      assertInode(parent);
      if (writeRoots !== undefined || Reflect.get(controls, "ancestors") !== undefined || Reflect.get(controls, "entries") !== undefined || !fuse.writeChild) throw new FsError("ENOTSUP");
      const selected = settings.mode === undefined && creationMask !== undefined && (await dispatch(fuse.getattr, controls, parent, undefined, directoryOptions(controls))).permissions === false
        ? { ...settings, ...controls } : creationOptions({ ...settings, ...controls });
      return dispatch(fuse.writeChild, controls, parent, name, bytes, selected);
    }), undefined, true),
    readChild: (parent, name, maxBytes, settings) => invoke(settings, controls => onInode(parent, () => {
      assertInode(parent);
      if (!fuse.readChild) throw new FsError("ENOTSUP");
      return dispatch(fuse.readChild, controls, parent, name, maxBytes, controls);
    })),
    openReadRange: (ino, start, endExclusive, settings) => invoke(settings, controls => onInode(ino, async () => {
      assertInode(ino);
      if (!fuse.openReadRange) throw new FsError("ENOTSUP");
      const fh = await dispatch(fuse.openReadRange, controls, ino, start, endExclusive, controls);
      handles.set(fh, { ino, pending: new Set(), writable: false });
      opens.set(ino, (opens.get(ino) ?? 0) + 1);
      return fh;
    }), fh => release(ino, fh, { discard: true })),
    openSnapshot: (ino, settings) => invoke(settings, controls => onInode(ino, async () => {
      assertInode(ino);
      if (!fuse.openSnapshot) throw new FsError("ENOTSUP");
      const fh = await dispatch(fuse.openSnapshot, controls, ino, controls);
      handles.set(fh, { ino, pending: new Set(), writable: false });
      opens.set(ino, (opens.get(ino) ?? 0) + 1);
      return fh;
    }), fh => release(ino, fh, { discard: true })),
    open: (ino, settings) => invoke(settings, controls => onInode(ino, async () => {
      assertInode(ino);
      const { access, writeOperation, synchronization } = controls as FuseOpenOptions;
      if (synchronization !== undefined) {
        if (synchronization !== "data" && synchronization !== "all") throw new FsError("EINVAL");
        if (!fuse.fsync) throw new FsError("ENOTSUP");
      }
      if (writeOperation !== undefined) {
        if (writeOperation !== "write" && writeOperation !== "append") throw new FsError("EINVAL");
        if (!fuse[writeOperation]) throw new FsError("ENOTSUP");
      }
      const writableHandle = access === "write" || access === "readwrite";
      const fh = await dispatch(fuse.open!, controls, ino, writableHandle ? writeOptions(ino, controls) : controls);
      handles.set(fh, { ino, pending: new Set(), writable: writableHandle });
      opens.set(ino, (opens.get(ino) ?? 0) + 1);
      return fh;
    }), fh => release(ino, fh, { discard: true })),
    fileInfo: (ino, fh, settings) => invoke(settings, controls => {
      assertHandle(ino, fh);
      if (!fuse.fileInfo) throw new FsError("ENOTSUP");
      return onHandle(ino, fh, async () => {
        const info = await dispatch(fuse.fileInfo!, controls, ino, fh, controls);
        const seekable = info?.seekable;
        const appendPosition = info?.appendPosition;
        const wholeFile = info?.wholeFile;
        const publication = info?.publication;
        if (typeof seekable !== "boolean" || appendPosition !== undefined && typeof appendPosition !== "boolean"
          || wholeFile !== undefined && typeof wholeFile !== "boolean"
          || publication !== undefined && publication !== "conditional" && publication !== "staged") throw new FsError("EIO");
        return { seekable, ...(wholeFile === undefined ? {} : { wholeFile }), ...(appendPosition === undefined ? {} : { appendPosition }),
          ...(publication === undefined ? {} : { publication }) };
      });
    }),
    seekEnd: (ino, fh, settings) => invoke(settings, controls => {
      assertHandle(ino, fh);
      if (!fuse.seekEnd) throw new FsError("ENOTSUP");
      return onHandle(ino, fh, async () => {
        const position = await dispatch(fuse.seekEnd!, controls, ino, fh, controls);
        if (typeof position !== "bigint" || position < 0n || position > 0x7fffffffffffffffn) throw new FsError("EIO");
        return position;
      });
    }),
    probeRead: (ino, fh, settings) => invoke(settings, controls => {
      assertHandle(ino, fh);
      if (!fuse.probeRead) throw new FsError("ENOTSUP");
      return onHandle(ino, fh, async () => {
        const readiness = await dispatch(fuse.probeRead!, controls, ino, fh, controls);
        if (readiness !== "ready" && readiness !== "blocked" && readiness !== "unknown") throw new FsError("EIO");
        return readiness;
      });
    }),
    read: (ino, fh, offset, size, settings) => invoke(settings, controls => {
      assertHandle(ino, fh);
      return onHandle(ino, fh, () => dispatch(fuse.read!, controls, ino, fh, offset, size, controls));
    }),
    write: (ino, fh, offset, bytes, settings) => invoke(settings, controls => {
      assertHandle(ino, fh);
      if (writeRoots !== undefined && !handles.get(fh)!.writable) throw new FsError("EACCES");
      if (!fuse.write) throw new FsError("ENOTSUP");
      return onHandle(ino, fh, () => dispatch(fuse.write!, controls, ino, fh, offset, bytes, writeOptions(ino, controls)));
    }, undefined, true),
    append: (ino, fh, bytes, settings) => invoke(settings, controls => {
      assertHandle(ino, fh);
      if (writeRoots !== undefined && !handles.get(fh)!.writable) throw new FsError("EACCES");
      if (!fuse.append) throw new FsError("ENOTSUP");
      return onHandle(ino, fh, () => dispatch(fuse.append!, controls, ino, fh, bytes, writeOptions(ino, controls)));
    }, undefined, true),
    flush: (ino, fh, settings) => invoke(settings, controls => {
      assertHandle(ino, fh);
      if (writeRoots !== undefined && !handles.get(fh)!.writable) throw new FsError("EACCES");
      if (!fuse.flush) throw new FsError("ENOTSUP");
      return onHandle(ino, fh, () => dispatch(fuse.flush!, controls, ino, fh, controls));
    }, undefined, true),
    fsync: (ino, fh, dataOnly, settings) => invoke(settings, controls => {
      assertHandle(ino, fh);
      if (writeRoots !== undefined && !handles.get(fh)!.writable) throw new FsError("EACCES");
      if (!fuse.fsync) throw new FsError("ENOTSUP");
      return onHandle(ino, fh, () => dispatch(fuse.fsync!, controls, ino, fh, dataOnly, controls));
    }, undefined, true),
    setattr: (ino, changes, fh, settings) => invoke(settings, controls => {
      if (fh === undefined) assertInode(ino); else assertHandle(ino, fh);
      if (!fuse.setattr) throw new FsError("ENOTSUP");
      return fh === undefined ? onInode(ino, () => dispatch(fuse.setattr!, controls, ino, changes, fh, writeOptions(ino, controls)))
        : onHandle(ino, fh, () => dispatch(fuse.setattr!, controls, ino, changes, fh, writeOptions(ino, controls)));
    }, undefined, true),
    async confirmFollow(proof, settings) {
      settings?.signal?.throwIfAborted();
      const { root, link, operand, canonical, confined, followFinal, allowMissing, absolutePrefix } = proof;
      const { parent, ino, name } = link;
      assertInode(root); assertInode(parent); assertInode(ino);
      const held = { root, link: { parent, ino, name: name.slice() }, operand: operand.slice(),
        canonical: canonical.slice(), confined, followFinal, allowMissing, ...(absolutePrefix ? { absolutePrefix: absolutePrefix.slice() } : {}) };
      return invoke(settings, controls => onInode(root, () => onInode(parent, () => onInode(ino, async () => {
        const confirm = fuse.confirmFollow;
        if (confirm) await dispatch(confirm, controls, held, controls);
      }))));
    },
    readlink: (ino, settings) => invoke(settings, controls => {
      assertInode(ino);
      return onInode(ino, () => dispatch(fuse.readlink!, controls, ino, controls));
    }),
    async opendir(ino, settings) {
      return invoke(directoryOptions(settings), controls => onInode(ino, async () => {
        assertInode(ino);
        const dh = await dispatch(fuse.opendir!, controls, ino, controls);
        directories.set(dh, { ino, pending: new Set(), queue: Promise.resolve() });
        opens.set(ino, (opens.get(ino) ?? 0) + 1);
        return dh;
      }), dh => releaseDirectory(ino, dh));
    },
    async readdir(ino, dh, offset, maximum, settings) {
      return invoke(directoryOptions(settings), controls => {
        const held = directories.get(dh);
        if (!held || held.ino !== ino) throw new FsError("EBADF");
        if (typeof offset !== "bigint" || offset < 0n || offset > 0xffffffffffffffffn || !Number.isSafeInteger(maximum) || maximum < 0) throw new FsError("EINVAL");
        const reading = held.queue.then(async () => {
          const page = await dispatch(fuse.readdir!, controls, ino, dh, offset, maximum, controls);
          assertOpen(controls);
          if (!page || !Array.isArray(page.entries) || typeof page.eof !== "boolean" || page.entries.length > maximum
            || (maximum === 0 ? page.eof : !page.entries.length && !page.eof)) throw new FsError("EIO", { syscall: "readdir" });
          if (maximum === 0) return { entries: [], eof: false };
          const cursor = held.cursor?.offset === offset && offset !== 0n
            ? { ...held.cursor } : { offset, anchor: offset, distance: 0n, power: 1n };
          const entries = page.entries.map(entry => {
            if (!entry || typeof entry !== "object") throw new FsError("EIO", { syscall: "readdir" });
            const { name, type, nextOffset } = entry;
            if (!(name instanceof Uint8Array) || !name.length || name.includes(0) || name.includes(47)
              || name.length === 1 && name[0] === 46 || name.length === 2 && name[0] === 46 && name[1] === 46
              || !["file", "directory", "symlink", "character", "fifo", "socket"].includes(type)
              || typeof nextOffset !== "bigint" || nextOffset <= 0n || nextOffset > 0xffffffffffffffffn
              || nextOffset === cursor.offset || nextOffset === cursor.anchor) throw new FsError("EIO", { syscall: "readdir" });
            cursor.offset = nextOffset;
            if (++cursor.distance === cursor.power) {
              cursor.anchor = nextOffset; cursor.distance = 0n;
              if (cursor.power < 0x10000000000000000n) cursor.power *= 2n;
            }
            return { name: new Uint8Array(name), type, nextOffset };
          });
          held.cursor = cursor;
          return { entries, eof: page.eof };
        });
        held.queue = reading.then(() => {}, () => {});
        held.pending.add(reading);
        void reading.then(() => held.pending.delete(reading), () => held.pending.delete(reading));
        return reading;
      });
    },
    fsyncdir: (ino, dh, dataOnly, settings) => invoke(directoryOptions(settings), async controls => {
      const held = directories.get(dh);
      if (!held || held.ino !== ino) throw new FsError("EBADF");
      if (typeof dataOnly !== "boolean") throw new FsError("EINVAL");
      if (!fuse.fsyncdir) throw new FsError("ENOTSUP");
      const syncing = Promise.resolve().then(() => dispatch(fuse.fsyncdir!, controls, ino, dh, dataOnly, controls));
      held.pending.add(syncing);
      try { await syncing; } finally { held.pending.delete(syncing); }
    }, undefined, true),
    releasedir: (ino, dh) => track(() => releaseDirectory(ino, dh)),
    // Cleanup transfers ownership once; an ambiguous failure cannot be replayed.
    release: (ino, fh, options) => track(() => release(ino, fh, options)),
    forget: (ino, count) => track(() => forget(ino, count)),
  };
  for (const method of ["getlk", "setlk", "releaseLocks", "getxattr", "listxattr", "ioctl", "setIoFlags", "getpath", "statChild", "statChildren", "readdirChild", "scanTree", "searchCandidates", "readAll", "readChild", "writeChild", "openReadRange", "openSnapshot", "fileInfo", "seekEnd", "probeRead", "write", "append", "setattr", "flush", "fsync", "fsyncdir", "create", "createAnonymous", "mkdir", "unlink", "rmdir", "removeTree", "removeRecursive", "prepareTreeCleanup", "checkTreeCleanup", "checkEntries", "trashPut", "trashList", "trashRestore", "rename", "checkLink", "link", "symlink", "publish", "publishBatch", "publishSymlink"] as const) {
    if (!fuse[method]) delete scoped[method];
  }
  const inspection = fuseAtomicInspections.get(fuse);
  if (inspection) {
    const inspect = (ino: FuseInode): void => {
      if (closed) throw new FsError("EBADF");
      assertOpen(); assertInode(ino);
    };
    fuseAtomicInspections.set(scoped, {
      ...(inspection.hasChildren ? { hasChildren(ino: FuseInode, visible: (name: string) => boolean) {
        inspect(ino); return inspection.hasChildren!(ino, visible);
      } } : {}),
      getattr(ino) { inspect(ino); return inspection.getattr(ino); },
      lookup(parent, name) { inspect(parent); return inspection.lookup(parent, name); },
      matches(parent, name, ino) { inspect(parent); inspect(ino); return inspection.matches(parent, name, ino); },
    });
  }
  registerFuseIdentity(scoped, (ino, settings) => invoke(settings, controls => onInode(ino, async () => {
    assertInode(ino); return resolveFuseIdentity(fuse, ino, controls);
  })));
  scoped.sameInode = (ino, other, settings) => invoke(settings, controls => onInode(ino, () => onInode(other, async () => {
    assertInode(ino); assertInode(other);
    const compare = fuse.sameInode;
    assertOpen(controls);
    return compare ? dispatch(compare, controls, ino, other, controls) : ino === other ? true : undefined;
  })));
  registerFuseCensus(scoped, (inodes, limits, settings, admission) => {
    if (closed) throw new FsError("EBADF");
    assertOpen(settings);
    for (const ino of inodes) assertInode(ino);
    const current = fuseQuotaCensuses.get(fuse)?.(inodes, limits, settings, admission);
    if (!current) return undefined;
    return { ...current, charge() {
      admit(settings); assertOpen(settings);
      current.charge?.();
    } };
  });
  inheritFuseRuntimeIdentity(scoped, fuse);
  Object.defineProperty(scoped, "metadataRevision", { get: () => closed ? undefined : fuse.metadataRevision });
  return scoped;
}
