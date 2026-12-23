import { registerFuseIdentity, resolveFuseIdentity, compareFuseInodes } from "../fuse-identity.js";
import type { FsOptions } from '../../contracts/filesystem.js';
import type { FuseEntry, FuseFileHandle, FuseFileSystem, FuseInode, FusePublicationOptions, FuseRevision, FuseStat } from '../../contracts/fuse.js';
import { FsError, isFsError } from '../../contracts/errors.js';
import { readBytes } from '../../contracts/io.js';
import { composeAbortSignals } from '../../contracts/abort.js';
import { finishCleanup } from '../../contracts/cleanup.js';
import { scopeFuseFileSystem } from '../fuse-scoped.js';
import { fuseAtomicInspections, fuseCommitGuard, fuseCopyUpCensus, fuseQuotaCensus, fuseQuotaCensuses } from '../fuse-atomic.js';
import { budgetKey } from '../../platform/transport-budget.js';
export interface FuseQuotaOptions {
  readonly maxBytes?: number;
  readonly maxFileBytes?: number;
  readonly maxOpenFiles?: number;
  readonly maxScanEntries?: number;
  readonly maxScanDepth?: number;
}

export class FileSystemQuotaError extends Error {
  readonly code = 'ENOSPC';
  constructor(readonly maxBytes: number) {
    super(`Filesystem quota exceeded (${maxBytes} bytes)`);
    this.name = 'FileSystemQuotaError';
  }
}

/** Namespace scans and mutations are serialized. Anonymous and unlinked
 * acquisitions remain charged until their final cleanup completes. Logical byte
 * accounting includes private growth and retained immutable generations; backing
 * allocation, transport buffers and spill pages keep their own resource limits. */
export function createQuotaFuseFileSystem(backing: FuseFileSystem, options: FuseQuotaOptions): FuseFileSystem {
  const limits = {
    maxBytes: options.maxBytes === undefined ? Infinity : options.maxBytes,
    maxFileBytes: options.maxFileBytes === undefined ? Infinity : options.maxFileBytes,
    maxOpenFiles: options.maxOpenFiles === undefined ? Infinity : options.maxOpenFiles,
    maxScanEntries: options.maxScanEntries === undefined ? Infinity : options.maxScanEntries,
    maxScanDepth: options.maxScanDepth === undefined ? Infinity : options.maxScanDepth,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== undefined && value !== Infinity && (!Number.isSafeInteger(value) || value < 0))
      throw new RangeError(`${name} must be a nonnegative safe integer or Infinity`);
  }
  let queue: Promise<unknown> = Promise.resolve();
  let mutationVersion = 0;
  const lock = async () => {
    const previous = queue;
    let unlock!: () => void;
    queue = new Promise<void>(resolve => { unlock = resolve; });
    await previous;
    return unlock;
  };
  const mutate = async <Value>(operation: () => Promise<Value>): Promise<Value> => {
    const unlock = await lock();
    try { return await operation(); } finally { mutationVersion++; unlock(); }
  };
  const publicationLifetime = new AbortController();
  const publications = new Set<Promise<FuseEntry>>();
  // Reserve only net publication growth: replacement credit is still checked
  // against current retained generations before each chunk and the final commit.
  const reservations = new Set<{ bytes: bigint }>();
  const owned = scopeFuseFileSystem(backing, () => {}, new AbortController().signal);
  const references = new Map<FuseInode, number>();
  const handles = new Map<FuseFileHandle, FuseInode>();
  const privateHandles = new Map<FuseFileHandle, { baseline: FuseStat; generation: object; size: bigint; synchronized: boolean;
    identity?: Awaited<ReturnType<typeof resolveFuseIdentity>> }>();
  const dirtyHandles = new Set<FuseFileHandle>();
  const privateGroups = new Map<object | undefined, Map<object | string | undefined, typeof privateHandles>>();
  const forgetPrivate = (fh: FuseFileHandle) => {
    const held = privateHandles.get(fh);
    if (!held) return;
    const nodes = privateGroups.get(held.identity?.domain)!;
    const group = nodes.get(held.identity?.node)!;
    group.delete(fh);
    if (!group.size) nodes.delete(held.identity?.node);
    if (!nodes.size) privateGroups.delete(held.identity?.domain);
    privateHandles.delete(fh);
    dirtyHandles.delete(fh);
  };
  const releases = new Map<FuseFileHandle, Promise<void>>();
  const forgets = new Set<Promise<void>>();
  const retireObservers = new Set<(ino: FuseInode) => () => void>();
  const publicationAdmissions = new Set<() => void>();
  let closed = false;
  let openings = 0;
  let retirementVersion = 0;
  let destruction: Promise<void> | undefined;
  const check = (controls: FsOptions = {}) => { if (closed) throw new FsError('EBADF'); controls.signal?.throwIfAborted(); };
  const retain = <Entry extends FuseEntry>(entry: Entry): Entry => { references.set(entry.ino, (references.get(entry.ino) ?? 0) + 1); return entry; };
  const live = (ino: FuseInode) => references.has(ino) || [...handles.values()].includes(ino);
  const checkSize = (size: bigint) => {
    if (typeof size !== 'bigint' || size < 0n) throw new FsError('EIO');
  };
  const metadataOptions = (controls: FsOptions): FsOptions => ({
    ...(controls.signal === undefined ? {} : { signal: controls.signal }),
    ...(controls.pathLimits === undefined ? {} : { pathLimits: controls.pathLimits }),
    ...(controls.removal === undefined ? {} : { removal: controls.removal }),
    [budgetKey]: Reflect.get(controls, budgetKey),
  } as FsOptions);
  const matchesRevision = async (ino: FuseInode, fh: FuseFileHandle | undefined, expected: FuseRevision | undefined, controls: FsOptions = {}) => {
    if (expected === undefined) return false;
    try { await owned.getattr(ino, fh, { ...controls, expected }); return true; }
    catch (error) {
      controls.signal?.throwIfAborted();
      if (isFsError(error, 'EAGAIN') || isFsError(error, 'ENOTSUP')) return false;
      throw error;
    }
  };
  // Prove baseline equivalence while this image is clean; private edits can then
  // retain the accounting group without comparing opaque historical receipts.
  const generation = async (ino: FuseInode, fh: FuseFileHandle, identity: Awaited<ReturnType<typeof resolveFuseIdentity>>, controls: FsOptions = {}) => {
    for (const [domain, nodes] of privateGroups) {
      // Only equal trusted domains prove distinct nodes cannot alias. Unknown
      // identities and other domains retain the conservative revision probes.
      const groups = identity && domain === identity.domain ? [nodes.get(identity.node)] : nodes.values();
      for (const group of groups) if (group) for (const held of group.values()) {
        if (await matchesRevision(ino, fh, held.baseline.revision, controls)) return held.generation;
      }
    }
    return {};
  };
  const scan = async (controls: FsOptions) => {
    controls = { ...metadataOptions(controls), [fuseQuotaCensus]: true } as FsOptions;
    for (;;) {
    const started = retirementVersion;
    const sizes = new Map<FuseInode, bigint>(), counts = new Map<FuseInode, bigint>();
    const acquired: FuseInode[] = [];
    const release = async () => {
      const results = await Promise.allSettled(acquired.splice(0).map(ino => owned.forget(ino, 1)));
      const failed = results.find(result => result.status === 'rejected'); if (failed?.status === 'rejected') throw failed.reason;
    };
    let remaining = limits.maxScanEntries ?? Infinity;
    const ancestors = new Set<FuseInode>();
    const visit = async (ino: FuseInode, depth: number): Promise<void> => {
      controls.signal?.throwIfAborted();
      if (ancestors.has(ino)) throw new FsError('ELOOP');
      if (depth > (limits.maxScanDepth ?? Infinity)) throw new FsError('EFBIG');
      counts.set(ino, (counts.get(ino) ?? 0n) + 1n);
      const dh = await owned.opendir(ino, controls), seen = new Set<bigint>();
      let offset = 0n;
      ancestors.add(ino);
      try {
        let eof = false;
        while (!eof) {
          const page = await owned.readdir(ino, dh, offset, Math.min(256, remaining + 1), controls);
          for (const entry of page.entries) {
            if (--remaining < 0) throw new FsError('EFBIG');
            const child = await owned.lookup(ino, entry.name, controls);
            acquired.push(child.ino);
              if (child.attr.type === 'directory') await visit(child.ino, depth + 1);
              else {
                checkSize(child.attr.size);
                sizes.set(child.ino, child.attr.size);
                counts.set(child.ino, (counts.get(child.ino) ?? 0n) + 1n);
              }
          }
          eof = page.eof || !page.entries.length;
          if (!eof) {
            offset = page.entries.at(-1)!.nextOffset;
            if (offset === 0n || seen.has(offset)) throw new FsError('EIO');
            seen.add(offset);
          }
        }
      } finally { ancestors.delete(ino); await owned.releasedir(ino, dh); }
    };
    try {
    await visit(owned.root, 0);
    while (releases.size || forgets.size) await Promise.allSettled([...releases.values(), ...forgets]);
    const handlesByInode = new Map<FuseInode, FuseFileHandle[]>();
    for (const [fh, ino] of handles) {
      const opened = handlesByInode.get(ino);
      if (opened) opened.push(fh); else handlesByInode.set(ino, [fh]);
    }
    for (const ino of new Set([...references.keys(), ...handlesByInode.keys()])) {
      while (releases.size || forgets.size) await Promise.allSettled([...releases.values(), ...forgets]);
      // Cleanup can retire grouped handles while earlier metadata reads yield.
      const opened = (handlesByInode.get(ino) ?? []).filter(fh => handles.get(fh) === ino);
      if (!opened.length && !references.has(ino)) continue;
      const published = await owned.getattr(ino, undefined, controls);
      const metadata = [published, ...await Promise.all(opened.filter(fh => !privateHandles.has(fh)).map(fh => owned.getattr(ino, fh, controls)))];
      for (const attr of metadata) if (attr.type !== 'directory') {
        checkSize(attr.size);
        sizes.set(ino, attr.size > (sizes.get(ino) ?? 0n) ? attr.size : sizes.get(ino) ?? 0n);
      }
    }
    // Every visible name stays charged. A retained token without a name adds
    // storage only when it is not a proven alias of an already charged inode.
    const chargedCounts = new Map(counts);
    if ([...sizes.keys()].some(ino => !counts.has(ino))) {
      const identities = new Map<FuseInode, Awaited<ReturnType<typeof resolveFuseIdentity>>>();
      const groups = new Map<object | undefined, Map<object | string, Set<FuseInode>>>();
      const sharedDomains = new Set<object | undefined>();
      for (const ino of sizes.keys()) {
        const identity = await resolveFuseIdentity(owned, ino, controls);
        identities.set(ino, identity);
        if (!identity?.isolated) sharedDomains.add(identity?.domain);
        let nodes = groups.get(identity?.domain);
        if (!nodes) groups.set(identity?.domain, nodes = new Map());
        const key = identity?.node ?? ino;
        let group = nodes.get(key);
        if (!group) nodes.set(key, group = new Set());
        group.add(ino);
      }
      for (const [ino, size] of sizes) {
        if (counts.has(ino)) continue;
        const identity = identities.get(ino);
        findAlias: for (const [domain, nodes] of groups) {
          // Distinct nodes in one trusted domain and independently owned domains
          // cannot alias. Shared or unknown storage still needs a comparison.
          if (identity?.isolated && domain !== identity.domain && !sharedDomains.has(domain)) continue;
          const candidates = identity && domain === identity.domain ? [nodes.get(identity.node)] : nodes.values();
          for (const group of candidates) if (group) for (const other of group) {
            if (ino === other) continue;
            if (await compareFuseInodes(owned, ino, owned, other, controls) !== true) continue;
            chargedCounts.set(ino, 0n);
            if (size > sizes.get(other)!) sizes.set(other, size);
            groups.get(identity?.domain)!.get(identity?.node ?? ino)!.delete(ino);
            break findAlias;
          }
        }
      }
    }
    let total = 0n;
    for (const [ino, size] of sizes) total += size * (chargedCounts.get(ino) ?? 1n);
    const aliases = async (ino: FuseInode, directory: boolean, possible = false): Promise<bigint> => {
      let count = 0n;
      for (const [other, occurrences] of counts) {
        if (sizes.has(other) === directory) continue;
        const same = await compareFuseInodes(owned, ino, owned, other, controls);
        if (same === true || possible && same === undefined) count += occurrences;
      }
      return count;
    };
    const retained: Array<{ ino: FuseInode; generation: object; bytes: bigint; identity?: Awaited<ReturnType<typeof resolveFuseIdentity>> }> = [];
    const retainedByGeneration = new Map<object, typeof retained>();
    const retainVersion = async (ino: FuseInode, stat: FuseStat, generation: object, bytes = stat.size): Promise<bigint> => {
      checkSize(bytes);
      const candidates = retainedByGeneration.get(generation);
      for (const previous of candidates ?? []) {
        if (previous.ino === ino || await compareFuseInodes(owned, ino, owned, previous.ino, controls) === true) {
          const growth = bytes > previous.bytes ? bytes - previous.bytes : 0n;
          previous.bytes += growth; return growth;
        }
      }
      const version = { ino, generation, bytes, identity: await resolveFuseIdentity(owned, ino, controls) };
      retained.push(version);
      if (candidates) candidates.push(version); else retainedByGeneration.set(generation, [version]);
      return bytes;
    };
    for (const [fh, held] of privateHandles) {
      const ino = handles.get(fh); if (ino === undefined) continue;
      const growth = held.size > held.baseline.size ? held.size - held.baseline.size : 0n;
      if (growth) total += growth * (await aliases(ino, false, true) || 1n);
      if (!await matchesRevision(ino, undefined, held.baseline.revision, controls)) {
        total += await retainVersion(ino, held.baseline, held.generation);
      } else if (dirtyHandles.has(fh)) {
        for (const [other, pinned] of privateHandles) {
          if (fh === other || pinned.generation !== held.generation) continue;
          const otherIno = handles.get(other)!;
          if (ino === otherIno || await compareFuseInodes(owned, ino, owned, otherIno, controls) !== false) {
            total += await retainVersion(ino, held.baseline, held.generation, held.size < held.baseline.size ? held.size : held.baseline.size); break;
          }
        }
      }
    }
    if (started !== retirementVersion) { await release(); continue; }
    return { total, sizes, counts, chargedCounts, aliases, release, retained, retainVersion };
    } catch (error) {
      await release().catch(() => {});
      controls.signal?.throwIfAborted();
      if (started !== retirementVersion) continue;
      throw error;
    }
    }
  };
  const assertTotal = (total: bigint, own?: { bytes: bigint }) => {
    for (const reservation of reservations) if (reservation !== own) total += reservation.bytes;
    if (limits.maxBytes !== Infinity && total > BigInt(limits.maxBytes)) throw new FileSystemQuotaError(limits.maxBytes);
  };
  const assertFileSize = (size: bigint) => {
    checkSize(size);
    if (limits.maxFileBytes !== Infinity && size > BigInt(limits.maxFileBytes)) throw new FsError('EFBIG');
  };
  const acquire = async <Value>(operation: () => Promise<Value>): Promise<Value> => {
    check();
    if (handles.size + openings >= (limits.maxOpenFiles ?? Infinity)) throw new FsError('EMFILE');
    openings++;
    try { return await operation(); } finally { openings--; }
  };
  const census = (ino: FuseInode, controls: FsOptions, directory = false) => {
    // Private generations and pending retirement keep the general admission path.
    if (privateHandles.size || releases.size || forgets.size) return undefined;
    const read = fuseQuotaCensuses.get(backing);
    if (!read) return undefined;
    const inodes = [...new Set([ino, ...references.keys(), ...handles.values()])];
    const inspection = fuseAtomicInspections.get(owned);
    for (const retained of inodes) inspection?.getattr(retained);
    const metadata = new Map([...references.keys()].map(ino => [ino, 1]));
    for (const retained of handles.values()) metadata.set(retained, (metadata.get(retained) ?? 1) + 1);
    const bounds = { maxEntries: limits.maxScanEntries, maxDepth: limits.maxScanDepth };
    const settings = metadataOptions(controls), admission = { target: ino, directory, metadata };
    const current = read(inodes, bounds, settings, admission);
    if (!current?.charge) return current;
    for (let index = 0; index < current.operations; index++) current.charge();
    // A caller's charge callback can mutate storage or decorate the traversal.
    // Observe again after charging; never cache namespace or content revisions.
    if (privateHandles.size || releases.size || forgets.size) return undefined;
    return read(inodes, bounds, settings, admission);
  };
  const resize = async (ino: FuseInode, next: bigint, controls: FsOptions, fh?: FuseFileHandle) => {
    assertFileSize(next);
    if (limits.maxBytes === Infinity) return;
    const current = census(ino, controls);
    if (current) {
      const entry = current.entries.get(ino)!;
      assertTotal(current.total + (next - entry.size) * (entry.count || 1n));
      return;
    }
    const privateHandle = fh === undefined ? undefined : privateHandles.get(fh);
    const previous = privateHandle && { size: privateHandle.size, dirty: dirtyHandles.has(fh!) };
    if (privateHandle) { privateHandle.size = next; dirtyHandles.add(fh!); }
    let state: Awaited<ReturnType<typeof scan>> | undefined;
    try {
      state = await scan(controls);
      if (privateHandle) { assertTotal(state.total); return; }
      let total = state.total;
      for (const [other, previous] of state.sizes) {
        let same;
        try { same = ino === other || await compareFuseInodes(owned, ino, owned, other, controls); }
        catch (error) {
          controls.signal?.throwIfAborted();
          // Only caller-owned references can disappear during the comparison.
          // Keep their scanned bytes charged, but do not grow a retired file.
          if (!isFsError(error, 'EBADF') || state.counts.has(other) || references.has(other)
            || [...handles].some(([fh, node]) => node === other && !releases.has(fh))) throw error;
          continue;
        }
        const delta = next - previous;
        if (same === true || same === undefined && delta > 0n)
          total += delta * (state.chargedCounts.get(other) ?? 1n);
      }
      for (const [handle, pinned] of privateHandles) {
        const other = handles.get(handle); if (other === undefined) continue;
        if (await matchesRevision(other, undefined, pinned.baseline.revision, controls)
          && (ino === other || await compareFuseInodes(owned, ino, owned, other, controls) !== false)) {
          total += await state.retainVersion(other, pinned.baseline, pinned.generation);
        }
      }
      assertTotal(total);
    } catch (error) {
      if (privateHandle && previous) {
        privateHandle.size = previous.size;
        if (!previous.dirty) dirtyHandles.delete(fh!);
      }
      throw error;
    } finally { await state?.release(); }
  };
  const creation = async (parent: FuseInode, size: bigint, controls: FsOptions, anonymous?: FuseInode) => {
    assertFileSize(size);
    if (limits.maxBytes === Infinity) return;
    // Linking an anonymous file transfers an existing charge; retain its general path.
    const current = anonymous === undefined ? census(parent, controls, true) : undefined;
    if (current) {
      assertTotal(current.total + size * (current.entries.get(parent)!.count || 1n));
      return;
    }
    const state = await scan(controls);
    try {
      const count = await state.aliases(parent, true, true);
      const retained = anonymous === undefined ? 0n : state.sizes.get(anonymous) ?? 0n;
      assertTotal(state.total - retained + size * (count || 1n));
    } finally { await state.release(); }
  };
  const publication = async (parent: FuseInode, name: Uint8Array, controls: FusePublicationOptions, retiring?: (name: Uint8Array) => boolean, reservation?: { bytes: bigint }) => {
    if (limits.maxBytes === Infinity) return assertFileSize;
    const inspection = fuseAtomicInspections.get(owned);
    if (controls.backup && !inspection) throw new FsError('ENOTSUP');
    const state = await scan(controls);
    const acquired: FuseEntry[] = [];
    const lookup = async (directory: FuseInode, entryName: Uint8Array) => {
      try { const entry = await owned.lookup(directory, entryName, controls); acquired.push(entry); return entry; }
      catch (error) { if (!(error instanceof FsError) || error.code !== 'ENOENT') throw error; return undefined; }
    };
    try {
      const prior = await lookup(parent, name);
      const priorSize = prior && prior.attr.type !== 'directory' ? state.sizes.get(prior.ino) ?? prior.attr.size : 0n;
      const directory = !(controls.preserveIdentity && prior);
      const target = directory ? parent : prior!.ino;
      const count = await state.aliases(target, directory) || 1n;
      const growthCount = await state.aliases(target, directory, true) || 1n;
      const backupCount = controls.backup ? await state.aliases(controls.backup.parent, true, true) || 1n : 0n;
      const backupCreditCount = controls.backup ? await state.aliases(controls.backup.parent, true) || 1n : 0n;
      const backup = controls.backup ? await lookup(controls.backup.parent, controls.backup.name) : undefined;
      const removed = new Map<FuseInode, { count: bigint; aliases: bigint; parent: FuseInode; name: Uint8Array }>();
      if (prior) removed.set(prior.ino, { count, aliases: await state.aliases(prior.ino, false), parent, name });
      if (backup) removed.set(backup.ino, { count: (removed.get(backup.ino)?.count ?? 0n) + backupCreditCount, aliases: await state.aliases(backup.ino, false),
        parent: controls.backup!.parent, name: controls.backup!.name });
      const credit = (committing: boolean) => {
        if (controls.preserveIdentity) {
          let retainedBytes = 0n;
          const retained = state.retained.map(held => ({ ...held }));
          for (const [fh, held] of privateHandles) {
            const ino = handles.get(fh)!;
            if (inspection && !inspection.matches(parent, name, ino)) continue;
            const previous = retained.find(previous => previous.generation === held.generation
              && (previous.ino === ino || inspection?.matches(parent, name, previous.ino)
                || held.identity !== undefined && previous.identity?.domain === held.identity.domain && previous.identity.node === held.identity.node));
            if (previous) {
              const growth = held.baseline.size > previous.bytes ? held.baseline.size - previous.bytes : 0n;
              retainedBytes += growth; previous.bytes += growth;
            } else {
              retained.push({ ino, generation: held.generation, bytes: held.baseline.size, identity: held.identity });
              retainedBytes += held.baseline.size;
            }
          }
          return priorSize * count - retainedBytes;
        }
        let total = 0n;
        for (const [ino, target] of removed) {
          // Commit inspection matches live acquisitions, whose tokens may differ
          // from the accounting scan after its temporary lookups were forgotten.
          const retained = !(controls.backup?.rename && ino === prior?.ino) && target.aliases === target.count
            && (!inspection || (committing ? retiring?.(target.name)
              || [...references.keys()].some(held => inspection!.matches(target.parent, target.name, held))
              || [...handles].some(([fh, held]) => !releases.has(fh) && inspection!.matches(target.parent, target.name, held)) : live(ino)));
          total += (state.sizes.get(ino) ?? 0n) * (target.count - (retained ? 1n : 0n));
        }
        return total;
      };
      const initialCredit = credit(false);
      return (size: bigint, committing = false) => {
        assertFileSize(size);
        const growth = -(committing ? credit(true) : initialCredit) + priorSize * backupCount + size * growthCount;
        assertTotal(state.total + growth, reservation);
        if (reservation) reservation.bytes = growth > 0n ? growth : 0n;
      };
    } finally { await Promise.all([...acquired.map(entry => owned.forget(entry.ino, 1)), state.release()]); }
  };
  const wrap = <Value>(controls: FsOptions, operation: () => Promise<Value>) => { check(controls); return mutate(async () => { check(controls); return operation(); }); };
  const remember = async (ino: FuseInode, fh: FuseFileHandle, controls: FsOptions, synchronized = false, snapshot = false) => {
    controls = metadataOptions(controls);
    handles.set(fh, ino);
    if (limits.maxBytes === Infinity) return;
    if (!snapshot) {
      if (!owned.fileInfo) return;
      let profile;
      try { profile = await owned.fileInfo(ino, fh, controls); }
      catch (error) { if (isFsError(error, 'ENOTSUP')) return; throw error; }
      if (profile.publication !== 'conditional' && profile.publication !== 'staged') return;
    }
    const baseline = await owned.getattr(ino, fh, controls);
    checkSize(baseline.size);
    const identity = await resolveFuseIdentity(owned, ino, controls);
    const held = { baseline, generation: await generation(ino, fh, identity, controls), size: baseline.size, synchronized, identity };
    privateHandles.set(fh, held);
    let nodes = privateGroups.get(identity?.domain);
    if (!nodes) privateGroups.set(identity?.domain, nodes = new Map());
    let group = nodes.get(identity?.node);
    if (!group) nodes.set(identity?.node, group = new Map());
    group.set(fh, held);
    for (const admit of publicationAdmissions) admit();
    if (!await matchesRevision(ino, undefined, baseline.revision, controls)) {
      const state = await scan(controls);
      try { assertTotal(state.total); } finally { await state.release(); }
    }
    for (const other of dirtyHandles) {
      if (other !== fh
        && await compareFuseInodes(owned, ino, owned, handles.get(other)!, controls) !== false) {
        const state = await scan(controls);
        try { assertTotal(state.total); } finally { await state.release(); }
        break;
      }
    }
  };
  const observe = async (ino: FuseInode, fh: FuseFileHandle, published: boolean, attempted?: bigint) => {
    const held = privateHandles.get(fh); if (!held) return;
    if (attempted !== undefined) { held.size = attempted; dirtyHandles.add(fh); }
    try {
      const attr = await owned.getattr(ino, fh);
      checkSize(attr.size);
      held.size = attr.size;
      if (published && attr.revision !== undefined) { held.generation = await generation(ino, fh, held.identity); held.baseline = attr; dirtyHandles.delete(fh); }
      else if (attr.revision !== undefined && await matchesRevision(ino, fh, held.baseline.revision)) dirtyHandles.delete(fh);
    } catch { /* Keep admitted storage reserved when a poisoned handle cannot report metadata. */ }
  };
  const core: FuseFileSystem = {
    ...owned,
    get root() { return owned.root; },
    get pathLimits() { return owned.pathLimits; },
    destroy() {
      if (destruction) return destruction;
      closed = true;
      publicationLifetime.abort(new FsError('EBADF'));
      return destruction = Promise.allSettled([...publications]).then(() => mutate(async () => {
        try { await owned.destroy(); }
        finally { references.clear(); handles.clear(); privateHandles.clear(); privateGroups.clear(); dirtyHandles.clear(); }
      }));
    },
    access(ino, mask, controls = {}) {
      check(controls);
      if (controls.appendBytes === undefined || !(mask & 2)) return owned.access(ino, mask, controls);
      return wrap(controls, async () => {
        // Publication and resize census directory handles coexist with copied
        // entries. Admit those backing resources before any ancestor is created.
        const admission = controls.copyUp
          ? { ...controls, [fuseCopyUpCensus]: limits.maxBytes !== Infinity || Reflect.get(controls, fuseCopyUpCensus) === 'resize'
            ? 'resize' : 'publication' } : controls;
        await owned.access(ino, mask, admission);
        const growth = controls.appendBytes!;
        if (typeof growth !== 'bigint' || growth < 0n || growth > 0xffffffffffffffffn) throw new FsError('EINVAL');
        const attr = await owned.getattr(ino, undefined, metadataOptions(controls));
        if (attr.type === 'directory') await creation(ino, growth, controls);
        else if (attr.type === 'file') await resize(ino, attr.size + growth, controls);
      });
    },
    async lookup(parent, name, controls = {}) { check(controls); return retain(await owned.lookup(parent, name, controls)); },
    async forget(ino, count) {
      check();
      const current = references.get(ino) ?? 0;
      if (!Number.isSafeInteger(count) || count < 0 || count > current) throw new FsError('EINVAL');
      retirementVersion++;
      const retired = count ? [...retireObservers].map(observe => observe(ino)) : [];
      if (count === current) references.delete(ino); else references.set(ino, current - count);
      const forgetting = owned.forget(ino, count).finally(() => {
        forgets.delete(forgetting);
        retirementVersion++;
        for (const finish of retired) finish();
      });
      forgets.add(forgetting);
      await forgetting;
    },
    async readAll(ino, maxBytes, controls = {}) {
      controls = metadataOptions(controls);
      check(controls);
      if (maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) throw new FsError('EINVAL');
      if (!owned.readAll) throw new FsError('ENOTSUP');
      const bytes = await owned.readAll(ino, Math.min(maxBytes, limits.maxFileBytes), controls);
      check(controls);
      assertFileSize(BigInt(bytes.byteLength));
      if (bytes.byteLength > maxBytes) throw new FsError('EFBIG');
      return bytes;
    },
    writeChild(parent, name, bytes, controls = {}) {
      name = name.slice(); bytes = bytes.slice(); controls = { ...controls };
      return wrap(controls, () => {
        if (!owned.writeChild || limits.maxBytes !== Infinity || bytes.byteLength > limits.maxFileBytes) throw new FsError('ENOTSUP');
        return owned.writeChild(parent, name, bytes, controls);
      });
    },
    async readChild(parent, name, maxBytes, controls = {}) {
      controls = metadataOptions(controls);
      check(controls);
      if (maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) throw new FsError('EINVAL');
      if (!owned.readChild) throw new FsError('ENOTSUP');
      const bytes = await owned.readChild(parent, name, Math.min(maxBytes, limits.maxFileBytes), controls);
      check(controls);
      assertFileSize(BigInt(bytes.byteLength));
      if (bytes.byteLength > maxBytes) throw new FsError('EFBIG');
      return bytes;
    },
    async openReadRange(ino, start, endExclusive, controls = {}) {
      controls = metadataOptions(controls);
      check(controls);
      if (!owned.openReadRange) throw new FsError('ENOTSUP');
      return acquire(async () => {
        const fh = await owned.openReadRange!(ino, start, endExclusive, controls);
        try {
          if (limits.maxFileBytes !== Infinity) assertFileSize((await owned.getattr(ino, fh, controls)).size);
          await remember(ino, fh, controls, false, true);
          return fh;
        } catch (error) {
          try { await owned.release(ino, fh, { discard: true }).catch(() => {}); }
          finally { handles.delete(fh); forgetPrivate(fh); }
          throw error;
        }
      });
    },
    async openSnapshot(ino, controls = {}) {
      controls = metadataOptions(controls);
      check(controls);
      if (!owned.openSnapshot) throw new FsError('ENOTSUP');
      return acquire(async () => {
        const fh = await owned.openSnapshot!(ino, controls);
        try {
          if (limits.maxFileBytes !== Infinity) assertFileSize((await owned.getattr(ino, fh, controls)).size);
          await remember(ino, fh, controls, false, true);
          return fh;
        } catch (error) {
          try { await owned.release(ino, fh, { discard: true }).catch(() => {}); }
          finally { handles.delete(fh); forgetPrivate(fh); }
          throw error;
        }
      });
    },
    async open(ino, controls = {}) {
      check();
      const { access, special, signal, writeOperation, synchronization, pathLimits, removal, ancestors, entries } = controls;
      const settings = {
        ...(access === undefined ? {} : { access }),
        ...(special === undefined ? {} : { special }),
        ...(signal === undefined ? {} : { signal }),
        ...(writeOperation === undefined ? {} : { writeOperation }),
        ...(synchronization === undefined ? {} : { synchronization }),
        ...(pathLimits === undefined ? {} : { pathLimits }),
        ...(removal === undefined ? {} : { removal }),
        ...(ancestors === undefined ? {} : { ancestors }),
        ...(entries === undefined ? {} : { entries }),
        ...(Reflect.get(controls, fuseCommitGuard) === undefined ? {} : { [fuseCommitGuard]: Reflect.get(controls, fuseCommitGuard) }),
        [budgetKey]: Reflect.get(controls, budgetKey)
      };
      check(settings);
      return acquire(async () => {
        const fh = await owned.open(ino, settings);
        try {
          if (limits.maxFileBytes !== Infinity) assertFileSize((await owned.getattr(ino, fh, settings)).size);
          await remember(ino, fh, settings, synchronization !== undefined);
          return fh;
        } catch (error) {
          try { await owned.release(ino, fh, { discard: true }).catch(() => {}); }
          finally { handles.delete(fh); forgetPrivate(fh); }
          throw error;
        }
      });
    },
    // A publication source can close a reader while the mutation queue is held.
    async release(ino, fh, options) {
      check();
      if (handles.get(fh) !== ino || releases.has(fh)) throw new FsError('EBADF');
      retirementVersion++;
      const retired = [...retireObservers].map(observe => observe(ino));
      const releasing = Promise.resolve().then(() => owned.release(ino, fh, options)).finally(() => {
        handles.delete(fh);
        forgetPrivate(fh);
        releases.delete(fh);
        retirementVersion++;
        for (const finish of retired) finish();
      });
      releases.set(fh, releasing);
      await releasing;
    },
  };
  // Single-file quota admission cannot reserve and commit an atomic batch.
  delete core.publishBatch;
  if (owned.create) core.create = (parent, name, controls) => {
    name = name.slice(); controls = { ...controls, ...(controls.signal === undefined ? {} : { signal: controls.signal }) };
    return wrap(controls, () => acquire(async () => {
      await creation(parent, 0n, controls);
      const entry = await owned.create!(parent, name, controls);
      try { assertFileSize(entry.attr.size); await remember(entry.ino, entry.fh, controls, controls.synchronization !== undefined); }
      catch (error) {
        await Promise.allSettled([owned.release(entry.ino, entry.fh, { discard: true }), owned.forget(entry.ino, 1), entry.cleanup?.close()]);
        handles.delete(entry.fh); forgetPrivate(entry.fh); throw error;
      }
      retain(entry); return entry;
    }));
  };
  if (owned.createAnonymous) core.createAnonymous = (parent, mode, controls = {}) => wrap(controls, () => acquire(async () => {
    await creation(parent, 0n, controls); const entry = await owned.createAnonymous!(parent, mode, controls);
    try { await remember(entry.ino, entry.fh, controls); return retain(entry); }
    catch (error) {
      await Promise.allSettled([owned.release(entry.ino, entry.fh, { discard: true }), owned.forget(entry.ino, 1)]);
      handles.delete(entry.fh); forgetPrivate(entry.fh); throw error;
    }
  }));
  if (owned.write) core.write = (ino, fh, offset, input, controls = {}) => {
    const bytes = input.slice();
    return wrap(controls, async () => {
      if (typeof offset !== 'bigint' || offset < 0n) throw new FsError('EINVAL');
      const current = await owned.getattr(ino, fh, metadataOptions(controls));
      checkSize(current.size);
      const next = current.size > offset + BigInt(bytes.length) ? current.size : offset + BigInt(bytes.length);
      if (bytes.length) await resize(ino, next, controls, fh);
      try { return await owned.write!(ino, fh, offset, bytes, controls); }
      finally { if (bytes.length) await observe(ino, fh, privateHandles.get(fh)?.synchronized === true, next); }
    });
  };
  if (owned.append) core.append = (ino, fh, input, controls = {}) => {
    const bytes = input.slice();
    return wrap(controls, async () => {
      const current = await owned.getattr(ino, fh, metadataOptions(controls));
      checkSize(current.size);
      const next = current.size + BigInt(bytes.length);
      if (bytes.length) await resize(ino, next, controls, fh);
      try { return await owned.append!(ino, fh, bytes, controls); }
      finally { if (bytes.length) await observe(ino, fh, privateHandles.get(fh)?.synchronized === true, next); }
    });
  };
  if (owned.setattr) core.setattr = (ino, attributes, fh, controls = {}) => {
    attributes = { ...attributes };
    return wrap(controls, async () => {
      if (attributes.size !== undefined) { if (typeof attributes.size !== 'bigint' || attributes.size < 0n) throw new FsError('EINVAL'); await resize(ino, attributes.size, controls, fh); }
      try { return await owned.setattr!(ino, attributes, fh, controls); }
      finally { if (fh !== undefined && attributes.size !== undefined) await observe(ino, fh, privateHandles.get(fh)?.synchronized === true, attributes.size); }
    });
  };
  if (owned.mkdir) core.mkdir = (parent, name, mode, controls = {}) => { name = name.slice(); return wrap(controls, async () => retain(await owned.mkdir!(parent, name, mode, controls))); };
  if (owned.checkLink) core.checkLink = (sourceParent, sourceName, targetParent, targetName, controls = {}) => {
    check(controls);
    return owned.checkLink!(sourceParent, sourceName, targetParent, targetName, controls);
  };
  if (owned.link) core.link = (ino, parent, name, controls = {}) => {
    name = name.slice();
    if (controls.backup) controls = { ...controls, backup: { ...controls.backup, name: controls.backup.name.slice() } };
    return wrap(controls, async () => {
      const attr = await owned.getattr(ino, undefined, metadataOptions(controls));
      if (controls.backup) {
        if (!controls.expected) throw new FsError('EINVAL');
        const assertSize = await publication(parent, name, { ...controls, expected: controls.expected });
        assertSize(attr.size);
        const inherited = (controls as typeof controls & { [fuseCommitGuard]?: () => void })[fuseCommitGuard];
        const guarded = { ...controls, [fuseCommitGuard]: () => { inherited?.(); assertSize(attr.size, true); } };
        return retain(await owned.link!(ino, parent, name, guarded));
      }
      await creation(parent, attr.size, controls, attr.nlink === 0n ? ino : undefined);
      return retain(await owned.link!(ino, parent, name, controls));
    });
  };
  if (owned.symlink) core.symlink = (parent, name, input, controls = {}) => {
    name = name.slice(); const target = input.slice();
    return wrap(controls, async () => { await creation(parent, BigInt(target.length), controls); return retain(await owned.symlink!(parent, name, target, controls)); });
  };
  if (owned.publish) core.publish = (parent, name, source, controls) => {
    name = name.slice(); controls = { ...controls, ...(controls.backup === undefined ? {} : {
      backup: { ...controls.backup, name: controls.backup.name.slice() },
    }) };
    check(controls);
    const cancellation = composeAbortSignals([publicationLifetime.signal, ...(controls.signal ? [controls.signal] : [])]);
    controls = { ...controls, signal: cancellation.signal };
    const publishing = (async () => {
      let unlock = await lock();
      const reservation = { bytes: 0n };
      reservations.add(reservation);
      let bounded: AsyncGenerator<Uint8Array> | undefined;
      let failed = true;
      try {
        check(controls);
        if (controls.preserveIdentity && controls.backup?.rename) throw new FsError('EINVAL');
        const inspection = fuseAtomicInspections.get(owned);
        const pending = new Set<Set<Uint8Array>>();
        let inspectionFailure: { reason: unknown } | undefined;
        const observe = (ino: FuseInode) => {
          // Capture identity before scope cleanup retires the token; backing
          // storage remains charged until the asynchronous cleanup settles.
          const matches = new Set<Uint8Array>();
          try {
            for (const target of [{ parent, name }, ...(controls.backup ? [controls.backup] : [])]) {
              if (inspection!.matches(target.parent, target.name, ino)) matches.add(target.name);
            }
          } catch (reason) { inspectionFailure ??= { reason }; }
          pending.add(matches);
          return () => { pending.delete(matches); };
        };
        if (inspection) retireObservers.add(observe);
        let admit: (() => void) | undefined;
        try {
          const retiring = (entryName: Uint8Array) => {
            if (inspectionFailure) throw inspectionFailure.reason;
            return [...pending].some(matches => matches.has(entryName));
          };
          let assertSize = await publication(parent, name, controls, retiring, reservation);
          let version = mutationVersion, retired = retirementVersion;
          assertSize(0n);
          let size = 0n;
          if (controls.preserveIdentity) {
            admit = () => assertSize(size, true);
            publicationAdmissions.add(admit);
          }
          const inherited = (controls as typeof controls & { [fuseCommitGuard]?: () => void })[fuseCommitGuard];
          const publicationControls = inspection
            ? { ...controls, [fuseCommitGuard]: () => { inherited?.(); assertSize(size, true); } } : controls;
          bounded = (async function* () {
            const iterator = readBytes(source, controls.signal);
            let finished = false;
            try {
              for (;;) {
                // Producer code and its cleanup may mutate this same quota view.
                // Hold the queue only while admitting bytes and running the backend.
                unlock();
                let next: IteratorResult<Uint8Array>;
                try { next = await iterator.next(); } finally { unlock = await lock(); }
                check(controls);
                if (version !== mutationVersion || retired !== retirementVersion && !releases.size && !forgets.size) {
                  assertSize = await publication(parent, name, controls, retiring, reservation);
                  version = mutationVersion; retired = retirementVersion;
                }
                if (!next.done) size += BigInt(next.value.length);
                assertSize(size);
                if (next.done) { finished = true; return; }
                yield next.value;
              }
            } finally {
              if (!finished) {
                unlock();
                try { await iterator.return(undefined); } finally { unlock = await lock(); }
              }
            }
          })();
          const entry = retain(await owned.publish!(parent, name, bounded, publicationControls));
          failed = false;
          return entry;
        } finally { retireObservers.delete(observe); if (admit) publicationAdmissions.delete(admit); }
      } finally {
        try { await finishCleanup(() => bounded?.return(undefined), failed); }
        finally { reservations.delete(reservation); mutationVersion++; unlock(); cancellation.dispose(); }
      }
    })();
    publications.add(publishing);
    void publishing.then(() => publications.delete(publishing), () => publications.delete(publishing));
    return publishing;
  };
  if (owned.publishSymlink) core.publishSymlink = (parent, name, input, controls) => {
    name = name.slice(); const target = input.slice(); controls = { ...controls, ...(controls.backup === undefined ? {} : {
      backup: { ...controls.backup, name: controls.backup.name.slice() },
    }) };
    return wrap(controls, async () => {
      const assertSize = await publication(parent, name, controls), size = BigInt(target.length);
      assertSize(size);
      const inherited = (controls as typeof controls & { [fuseCommitGuard]?: () => void })[fuseCommitGuard];
      const guarded = { ...controls, [fuseCommitGuard]: () => { inherited?.(); assertSize(size, true); } };
      return retain(await owned.publishSymlink!(parent, name, target, controls.backup ? guarded : controls));
    });
  };
  for (const method of ['flush', 'fsync'] as const) {
    const operation = owned[method]; if (!operation) continue;
    Reflect.set(core, method, (ino: FuseInode, fh: FuseFileHandle, ...args: unknown[]) => wrap({}, async () => {
      try { return await Reflect.apply(operation, owned, [ino, fh, ...args]); }
      finally { await observe(ino, fh, true); }
    }));
  }
  for (const method of ['unlink', 'rmdir', 'removeTree', 'removeRecursive', 'rename', 'trashPut'] as const) {
    const operation = owned[method]; if (!operation) continue;
    Reflect.set(core, method, (...args: unknown[]) => {
      const forwarded = args.map(arg => arg instanceof Uint8Array ? arg.slice() : arg);
      return wrap({}, () => Reflect.apply(operation, owned, forwarded) as Promise<unknown>);
    });
  }
  // Trash restoration can materialize storage outside the retained namespace;
  // this protocol exposes no receipt with which to reserve its byte count.
  if (owned.trashRestore) core.trashRestore = async () => { check(); throw new FsError('ENOTSUP'); };
  for (const method of ['access', 'getattr', 'statChild', 'statChildren', 'readdirChild', 'scanTree', 'searchCandidates', 'fileInfo', 'probeRead', 'seekEnd', 'getpath', 'read', 'readlink', 'confirmFollow', 'opendir', 'readdir', 'fsyncdir', 'releasedir'] as const) {
    const operation = core[method]; if (!operation) continue;
    Reflect.set(core, method, async (...args: unknown[]) => { check(); return Reflect.apply(operation, core, args); });
  }
  if (!owned.readAll) delete core.readAll;
  if (!owned.readChild) delete core.readChild;
  if (!owned.writeChild) delete core.writeChild;
  registerFuseIdentity(core, (ino, options) => { check(options); return resolveFuseIdentity(owned, ino, options); });
  core.sameInode = async (ino, other, options) => { check(options); return owned.sameInode!(ino, other, options); };
  return core;
}
