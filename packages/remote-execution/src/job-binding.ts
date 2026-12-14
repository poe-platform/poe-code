import { EndpointCapabilityGap, type EndpointLease, type NativeEndpointRequest } from './endpoint.js';
import { BytePath, decodeFileOffset, decodeObjectMetadata } from '@poe-platform/safe-fs/contracts/object';
import { FsError, isFsError } from '@poe-platform/safe-fs/contracts/errors';
import type { FuseFileSystem, FuseInode, WireObjectMetadata } from '@poe-platform/safe-fs/contracts';
import { openFuseFile, resolveFusePath, resolveFuseParent, resolveFusePublicationTarget, iterateFuseDirectory, mkdirFusePath, rmdirFusePath, removeFusePath, renameFusePath } from '@poe-platform/safe-fs/runtime-core';
import type { EffectStore, CanonicalEffectManifest, FileEffect } from './effects.js';
import type { RetainedReadFile } from './files.js';
import { admitCanonicalMetadata } from './canonical-metadata.js';
import type { NativeInvocation } from './materializations.js';
import { assertLogicalCwd } from './invocation-admission.js';
import { createDescriptorMaterialization, type MaterializedDescriptorHandles, type MaterializedDescriptorRight } from './descriptors.js';

export class JobEffectsError extends Error {
  constructor(cause: unknown, readonly effects: CanonicalEffectManifest) {
    super(cause instanceof Error ? cause.message : String(cause), { cause }); this.name = 'JobEffectsError';
  }
}

export class JobCallbackRecoveryError extends Error {
  readonly outcome = 'unknown';
  constructor(readonly sessionId: string, readonly epoch: string, readonly jobId: string) {
    super('Job callback retention ended; inspect the job before recovery');
    this.name = 'JobCallbackRecoveryError';
  }
}

export interface ReadinessWork {
  /** Metadata-only records namespace/identity setup without acquiring dependencies.
   * Speculative dependency preparation is advisory, including failed work.
   * Required work is the logically necessary admitted starting tree (such as cwd
   * and namespace installation); it must finish before process admission. Late
   * dependency discovery alone never makes that dependency required at startup. */
  kind: 'metadata-only' | 'speculative' | 'required';
  /** Unique within this workspace's readiness ledger. A source may have several
   * aliases, but one readiness obligation cannot have competing classifications. */
  identity: string;
  state: 'pending' | 'complete' | 'failed';
}
/** Replacing an observed data field with a getter cannot hide revoked work.
 * Existing metadata getters remain supported without a second invocation. */
function unchangedMetadata(record: object, key: string, before: PropertyDescriptor | undefined, value: unknown): boolean {
  const current = Object.getOwnPropertyDescriptor(record, key);
  if (!before || !current) return before === current;
  if ('value' in before) return 'value' in current && current.value === value;
  return !('value' in current) && current.get === before.get && current.set === before.set;
}
/** Own only admission metadata. Advisory acquisition/error payloads remain lazy;
 * neither an iterator nor an inherited slot can supply readiness evidence. */
export function snapshotReadiness(work: readonly ReadinessWork[]): ReadinessWork[] {
  if (!Array.isArray(work)) throw new Error('Incomplete required readiness');
  const length = work.length;
  const records: ReadinessWork[] = [];
  const descriptors: Record<string, PropertyDescriptor | undefined>[] = [];
  const slots: (PropertyDescriptor | undefined)[] = [];
  const snapshot = Array.from({ length }, (_, index) => {
    if (!Object.hasOwn(work, index)) throw new Error('Incomplete required readiness');
    slots.push(Object.getOwnPropertyDescriptor(work, index));
    const item = work[index];
    if (!item) throw new Error('Incomplete required readiness');
    records.push(item);
    descriptors.push(Object.fromEntries(['kind', 'identity', 'state']
      .map(key => [key, Object.getOwnPropertyDescriptor(item, key)])));
    return { kind: item.kind, identity: item.identity, state: item.state };
  });
  if (work.length !== length) throw new Error('Incomplete required readiness');
  // Later metadata accessors can revoke an earlier obligation without changing
  // ledger length. Check descriptors and data values without invoking getters again
  // or touching advisory acquisition/error payloads.
  for (let index = 0; index < length; index++) {
    if (!unchangedMetadata(work, String(index), slots[index], records[index]))
      throw new Error('Incomplete required readiness');
    for (const key of ['kind', 'identity', 'state'] as const) {
      if (!unchangedMetadata(records[index], key, descriptors[index][key], snapshot[index][key]))
        throw new Error('Incomplete required readiness');
    }
  }
  return snapshot;
}
export function assertRequiredReadiness(work: readonly ReadinessWork[], admitted?: readonly ReadinessWork[]): void {
  work = snapshotReadiness(work);
  if (admitted !== undefined) admitted = snapshotReadiness(admitted);
  const identities = new Set<string>();
  if (!work.some(item => item.kind === 'required')
    || work.some(item => {
      if (!item || typeof item.identity !== 'string' || !item.identity.length
        || identities.has(item.identity) || !['metadata-only', 'speculative', 'required'].includes(item.kind)
        || !['pending', 'complete', 'failed'].includes(item.state)
        || (item.kind === 'required' && item.state !== 'complete')) return true;
      identities.add(item.identity);
      return false;
    })) throw new Error('Incomplete required readiness');
  if (admitted !== undefined) {
    // Ledger order is bookkeeping, not authority. Keep the exact admitted set
    // of required identities while advisory records evolve independently.
    const required = new Set(work.filter(item => item.kind === 'required').map(item => item.identity));
    const expected = admitted.filter(item => item.kind === 'required');
    if (required.size !== expected.length || expected.some(item => !required.has(item.identity)))
      throw new Error('Incomplete or stale job materialization readiness');
  }
}
export interface ReadyJobWorkspace extends NativeInvocation {
  state: string;
  /** Unclassified entries are required for backward-compatible admission.
   * Advisory discovery must never be promoted to required file acquisition. */
  entries: readonly { state: string; kind?: ReadinessWork['kind'];
    /** Manifest entry identity, when this work belongs to a manifest. Namespace
     * setup without an entry index is identified by the readiness ledger. */
    index?: number;
  }[];
  readiness: readonly ReadinessWork[];
}
function completeStartingEntries(entries: ReadyJobWorkspace['entries']): boolean {
  const indexes = new Set<number>();
  return Array.isArray(entries) && Array.from(entries).every(entry => {
    if (!entry || !['pending', 'applied', 'failed', 'unknown'].includes(entry.state)
      || entry.kind !== undefined && !['metadata-only', 'speculative', 'required'].includes(entry.kind)) return false;
    if (entry.kind !== undefined && entry.kind !== 'required') return true;
    if (entry.state !== 'applied') return false;
    if (entry.index === undefined) return true;
    if (!Number.isSafeInteger(entry.index) || entry.index < 0 || indexes.has(entry.index)) return false;
    indexes.add(entry.index);
    return true;
  });
}
function requiredEntryIdentity(entries: ReadyJobWorkspace['entries']): string {
  const required = entries.filter(entry => entry.kind === undefined || entry.kind === 'required');
  // Indexed manifest records name obligations independently of observation
  // order. Unindexed namespace work retains its ordered admission evidence.
  const indexed = required.filter(entry => entry.index !== undefined).sort((a, b) => a.index! - b.index!);
  const unindexed = required.filter(entry => entry.index === undefined);
  return JSON.stringify({ indexed, unindexed });
}
interface AccessIdentity {
  sessionId: string; epoch: string; jobId: string; callbackId: string;
  fileId: string; stage: string;
}
export type JobFileRequest = AccessIdentity & (
  | { operation: 'descriptor-acquire'; fd: number; rights: MaterializedDescriptorRight[] }
  | { operation: 'descriptor-read'; handle: string; maxBytes: number }
  | { operation: 'descriptor-write'; handle: string; bytes: Uint8Array }
  | { operation: 'descriptor-seek'; handle: string; position: string }
  | { operation: 'descriptor-stat' | 'descriptor-close'; handle: string }
  | { operation: 'open'; path: number[]; access?: 'read' | 'write' | 'readwrite' }
  | { operation: 'create'; path: number[]; access?: 'read' | 'write' | 'readwrite'; flag?: 'w' | 'wx' | 'a' | 'ax'; mode?: number }
  | { operation: 'read'; handle: string; position: string; maxBytes: number }
  | { operation: 'write'; handle: string; position: string; bytes: number[] | Uint8Array }
  | { operation: 'append'; handle: string; bytes: number[] | Uint8Array }
  | { operation: 'stat' | 'close'; handle: string }
  | { operation: 'truncate'; handle: string; length: string }
  | { operation: 'rename'; path: number[]; destination: number[] }
  | { operation: 'mkdir'; path: number[]; mode?: number }
  | { operation: 'unlink'; path: number[] }
  | { operation: 'rmdir'; path: number[] }
  | { operation: 'readdir'; path: number[] }
  | { operation: 'readlink'; path: number[] }
  | { operation: 'capabilities'; path: number[]; create?: boolean; allowDirectory?: boolean }
  | { operation: 'path-access'; path: number[]; mode?: number }
  | { operation: 'realpath'; path: number[] }
  | { operation: 'path-stat'; path: number[] }
  | { operation: 'path-lstat'; path: number[] }
  | { operation: 'metadata'; handle: string; changes: WireObjectMetadata }
  | { operation: 'link'; handle: string; destination: number[] }
  | { operation: 'symlink'; path: number[]; target: number[] }
);
export interface BoundJobRun {
  jobId: string;
  invocation: NativeInvocation;
  /** Admission evidence only, never a replacement for live canonical access. */
  readiness: readonly ReadinessWork[];
  signal: AbortSignal;
  /** Called by the authenticated transport adapter with its locally retained
   * credential. Wire IDs and server paths cannot manufacture this capability. */
  access(credential: object, request: JobFileRequest): Promise<unknown>;
  /** Authenticated actual native socket stage; never called by discovery. */
  openEndpoint(credential: object, request: NativeEndpointRequest): Promise<EndpointLease>;
}
export interface JobBindingOptions extends NativeProcessLimits {
  sessionId: string; epoch: string; buildId: string; sourceAuthorityId: string; bindingId: string;
  fs: FuseFileSystem;
  credential: object;
  handles?: MaterializedDescriptorHandles;
  effects?: EffectStore;
  /** Fork an independently owned read retain at the actual output open. */
  retainOutput?(object: Pick<Awaited<ReturnType<typeof openFuseFile>>, "ino" | "fh" | "attr">): Promise<RetainedReadFile>;
  /** Admission for the verified executing build. Missing access is a gap. */
  endpoints?: { buildDigest: string; access: { open(request: NativeEndpointRequest): Promise<EndpointLease> } };
  maxCallbacks: number; maxHandles: number; maxIoBytes?: number;
  maxDirectoryEntries?: number;
  /** Atomically pin the named current revision until run and cleanup finish.
   * Only required starting-tree work may block readiness; speculative failures
   * remain advisory. The driver must mediate all native/delegate filesystem IO. */
  prepare(invocation: NativeInvocation, signal: AbortSignal): Promise<ReadyJobWorkspace>;
  /** Revalidate logically required live inputs immediately before native admission.
   * Speculative dependencies remain deferred to authenticated native accesses. */
  validate?(input: { workspace: ReadyJobWorkspace; invocation: NativeInvocation; signal: AbortSignal }): Promise<void>;
  /** Public admission snapshot plus the exact acquired driver capability.
   * Release reservations through acquired, never mutable public revision IDs. */
  release?(workspace: ReadyJobWorkspace, acquired: ReadyJobWorkspace): Promise<void>;
  run(input: BoundJobRun): Promise<{ exitCode: number }>;
}
/** In-process source admission evidence. Capture methods and their receivers,
 * never dependency bytes, before asynchronous session/materialization binding.
 * Mutable filesystem containers cannot authorize a replacement scratch facet. */
export function captureJobSource(fs: JobBindingOptions['fs']) {
  const methods = Object.freeze(Object.fromEntries([
    'lookup', 'forget', 'access', 'getattr', 'getpath', 'open', 'read', 'write', 'append',
    'setattr', 'create', 'mkdir', 'unlink', 'rmdir', 'rename', 'link', 'symlink',
    'release', 'readlink', 'opendir', 'readdir', 'releasedir',
  ].map(key => [key, Reflect.get(fs, key)])));
  return Object.freeze({ fs, root: fs.root, pathLimits: fs.pathLimits, methods });
}
export type JobSourceAdmission = ReturnType<typeof captureJobSource>;

const fields = ['sessionId', 'epoch', 'buildId', 'sourceAuthorityId', 'bindingId', 'materializationId', 'manifestId', 'manifestRevision', 'directoryRevision'] as const;
function octets(value: number[], empty = false, maxBytes = 1048576) {
  if (!Array.isArray(value) || (!empty && !value.length) || value.length > maxBytes) throw new TypeError('Invalid native octets');
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) throw new TypeError('Invalid native octets');
    const n = value[index];
    if (!Number.isInteger(n) || n < 1 || n > 255) throw new TypeError('Invalid native octets');
  }
}

/** Default aggregate bound, including one NUL terminator per argument. */
export const nativeArgvByteLimit = Infinity;

/** Local process admission bounds, independent of negotiated transport ceilings.
 * Each omitted bound defaults to Infinity. */
export interface NativeProcessLimits {
  /** Aggregate argument bytes, including one NUL terminator per argument. */
  maxArgvBytes?: number;
  /** Bytes in one argument, excluding its NUL terminator. */
  maxArgumentBytes?: number;
  /** UTF-8 bytes in the logical working directory. */
  maxPathBytes?: number;
}
export function resolveNativeProcessLimits(limits: NativeProcessLimits = {}): Required<NativeProcessLimits> {
  const { maxArgvBytes = nativeArgvByteLimit, maxArgumentBytes = Infinity, maxPathBytes = Infinity } = limits;
  for (const bound of [maxArgvBytes, maxArgumentBytes, maxPathBytes]) {
    if (bound !== Infinity && (!Number.isSafeInteger(bound) || bound < 1)) throw new TypeError('Invalid native process bound');
  }
  return { maxArgvBytes, maxArgumentBytes, maxPathBytes };
}

/** Validate the literal job description before handing it to a host adapter. */
export function assertJobInvocation(input: NativeInvocation, limits: NativeProcessLimits = {}): void {
  for (const field of fields) if (typeof input[field] !== 'string' || !input[field].length || input[field].length > 256) throw new TypeError('Incomplete job binding');
  assertNativeProcessView(input.cwd, input.originalArgv, limits);
}

/** Admit literal process names independently of resource acquisition and session
 * binding. Dependency discovery must not run for an inadmissible process view. */
export function assertNativeProcessView(cwd: number[], originalArgv: number[][], limits: NativeProcessLimits = {}): void {
  const { maxArgvBytes, maxArgumentBytes, maxPathBytes } = resolveNativeProcessLimits(limits);
  octets(cwd, false, maxPathBytes); assertLogicalCwd(cwd);
  if (!Array.isArray(originalArgv)) throw new TypeError('Original argv required');
  if (originalArgv.length > maxArgvBytes) throw new TypeError('Native argv limit');
  let remaining = maxArgvBytes;
  for (let index = 0; index < originalArgv.length; index++) {
    if (!Object.hasOwn(originalArgv, index)) throw new TypeError('Invalid native octets');
    const arg = originalArgv[index];
    octets(arg, true, maxArgumentBytes);
    if (arg.length >= remaining) throw new TypeError('Native argv limit');
    remaining -= arg.length + 1;
  }
}

/** Own the native indexed names, never advisory properties on their carriers.
 * Validate before allocation and again after observing caller-owned slots. */
function ownNativeProcessView(cwd: number[], originalArgv: number[][], limits: NativeProcessLimits) {
  assertNativeProcessView(cwd, originalArgv, limits);
  const argumentCount = originalArgv.length;
  const indexed = (bytes: number[]) => {
    const length = bytes.length;
    const owned = Array.from({ length }, (_, index) => {
      if (!Object.hasOwn(bytes, index)) throw new TypeError('Invalid native octets');
      return bytes[index];
    });
    if (bytes.length !== length) throw new TypeError('Invalid native octets');
    return owned;
  };
  const owned = {
    cwd: indexed(cwd),
    originalArgv: Array.from({ length: argumentCount }, (_, index) => {
      if (!Object.hasOwn(originalArgv, index)) throw new TypeError('Invalid native octets');
      return indexed(originalArgv[index]);
    }),
  };
  // Indexed accessors can append a late operand during copying. A prefix is
  // neither the original argv nor a complete process binding.
  if (originalArgv.length !== argumentCount) throw new TypeError('Invalid native octets');
  assertNativeProcessView(owned.cwd, owned.originalArgv, limits);
  return owned;
}

/** Invocation-local live authority. No staged pathname is ever a fallback.
 * Callback replay is process-local; a lost ledger requires unknown-outcome
 * recovery, never retransmission against a new binding instance. */
export function createJobBinding(options: JobBindingOptions) {
  options = Object.freeze({ ...options });
  const processLimits = resolveNativeProcessLimits(options);
  if (!options.credential || (typeof options.credential !== 'object' && typeof options.credential !== 'function'))
    throw new TypeError('Callback credential capability required');
  const endpointBuild = options.endpoints?.buildDigest;
  const endpointOpen = options.endpoints?.access.open.bind(options.endpoints.access);
  const maxIo = options.maxIoBytes ?? 1048576;
  const maxEntries = options.maxDirectoryEntries ?? 4096;
  for (const n of [options.maxCallbacks, options.maxHandles, maxIo, maxEntries]) if (!Number.isSafeInteger(n) || n < 1) throw new TypeError('Invalid job bound');
  const sourceAdmission = captureJobSource(options.fs);
  // Pin the issued native operations and receivers before asynchronous binding.
  const source = new Proxy(Object.create(options.fs) as FuseFileSystem, { get(_target, key) {
    if (key === 'root') return sourceAdmission.root;
    if (key === 'pathLimits') return sourceAdmission.pathLimits;
    const value = Reflect.get(sourceAdmission.methods, key);
    return typeof value === 'function' ? value.bind(options.fs) : value;
  } });
  const descriptorHandles = options.handles ? { acquire: options.handles.acquire.bind(options.handles) } : undefined;
  return {
    effects: options.effects,
    /** Engines pass their original scoped source capability to prevent reuse of
     * another invocation's binding. Direct callers use this binding's source. */
    async execute(input: NativeInvocation, signal: AbortSignal, sourceCapability?: JobBindingOptions['fs'], admittedSource?: JobSourceAdmission): Promise<{ exitCode: number }> {
      // The engine supplies its invocation's actual scoped capability. Serialized
      // authority IDs alone cannot detect a job borrowed from another invocation.
      if (sourceCapability !== undefined && sourceCapability !== options.fs) throw new Error('Job source capability mismatch');
      if (admittedSource && (admittedSource.fs !== sourceAdmission.fs
        || admittedSource.root !== sourceAdmission.root
        || admittedSource.pathLimits !== sourceAdmission.pathLimits
        || Object.keys(sourceAdmission.methods).some(key =>
          Reflect.get(admittedSource.methods, key) !== Reflect.get(sourceAdmission.methods, key))))
        throw new Error('Job source capability mismatch');
      // Capture top-level observations once, then admit octets before retaining
      // their copy. Validate again after copying any caller-owned nested arrays.
      // Private staging and advisory discovery are not job admission fields.
      // Observing their getters could eagerly acquire dependencies or surface a
      // speculative failure before the process reaches its native access stage.
      const description = Object.fromEntries([...fields, 'cwd', 'originalArgv']
        .map(field => [field, Reflect.get(input, field)])) as unknown as NativeInvocation;
      assertJobInvocation(description, processLimits);
      const invocation = { ...description, ...ownNativeProcessView(description.cwd, description.originalArgv, processLimits) };
      // Validate exactly the owned description passed to preparation and launch.
      // Local structural callers can expose getters; checking the caller and
      // copying it later would authorize a different session or source binding.
      assertJobInvocation(invocation, processLimits);
      for (const field of ['sessionId', 'epoch', 'buildId', 'sourceAuthorityId', 'bindingId'] as const) if (invocation[field] !== options[field]) throw new Error('Job authority mismatch');
      signal.throwIfAborted();
      const jobId = crypto.randomUUID();
      const handles = new Map<string, { fileId: string; object: Awaited<ReturnType<typeof openFuseFile>>; identity: string; access: 'read' | 'write' | 'readwrite'; path?: number[]; reads: AbortController }>();
      const reads = new AbortController();
      const descriptors = descriptorHandles ? createDescriptorMaterialization({ handles: descriptorHandles, maxHandles: options.maxHandles, maxIoBytes: maxIo }) : undefined;
      const descriptorOwners = new Map<string, string>();
      // Retiring handles still consume canonical retains until close settles.
      let closingHandles = 0;
      let acquiringHandles = 0;
      const namespaceChanges: { callbackId: string; path?: number[] }[] = [];
      options.effects?.settle({ state: 'running' });
      const outputIdentities = new Set<string>();
      const identities = new Map<FuseInode, { id: string; references: number; retainedOutput: boolean }>();
      const callbacks = new Map<string, { body: string; result: Promise<unknown> }>();
      const queues = new Map<string, Promise<unknown>>();
      const pending = new Set<Promise<unknown>>();
      const endpointLeases = new Set<EndpointLease>();
      let endpointAcquisitions = 0;
      let endpointCallbacks = 0;
      let closed = false;
      const openEndpoint: BoundJobRun['openEndpoint'] = async (credential, native) => {
        if (credential !== options.credential) throw new Error('Unauthorized endpoint callback');
        if (closed) throw new JobCallbackRecoveryError(invocation.sessionId, invocation.epoch, jobId);
        signal.throwIfAborted();
        if (!endpointOpen) throw new EndpointCapabilityGap();
        native = { ...native };
        const callerSignal = native.signal;
        native = { ...structuredClone({ ...native, signal: undefined }), signal: callerSignal };
        if (!endpointBuild || native.buildDigest !== endpointBuild) throw new Error('Endpoint build mismatch');
        if (endpointCallbacks >= options.maxCallbacks) throw new Error('Endpoint callback bound');
        if (endpointAcquisitions + endpointLeases.size >= options.maxHandles) throw new Error('Endpoint handle bound');
        endpointCallbacks++;
        endpointAcquisitions++;
        const acquisition = Promise.resolve().then(async () => {
          const lease = await endpointOpen({ ...native, signal: native.signal
            ? AbortSignal.any([signal, native.signal]) : signal });
          if (!lease || typeof lease.close !== 'function') throw new TypeError('Endpoint provider must return a retireable transport lease');
          const retire = lease.close.bind(lease);
          let closing: Promise<void> | undefined;
          const owned = { close() {
            return closing ??= Promise.resolve().then(retire).then(() => { endpointLeases.delete(owned); });
          } };
          endpointLeases.add(owned);
          if (closed || signal.aborted) {
            await owned.close();
            signal.throwIfAborted();
            throw new JobCallbackRecoveryError(invocation.sessionId, invocation.epoch, jobId);
          }
          return owned;
        });
        // Drain unawaited acquisitions without replacing the primary outcome.
        const drained = acquisition.then(() => {}, () => {});
        pending.add(drained);
        try { return await acquisition; }
        finally { endpointAcquisitions--; pending.delete(drained); }
      };
      let workspace: ReadyJobWorkspace | undefined;
      let acquiredWorkspace: ReadyJobWorkspace | undefined;
      function path(value: number[]): BytePath {
        octets(value);
        return new BytePath(Uint8Array.from(value[0] === 47 ? value : [...invocation.cwd, ...(invocation.cwd.at(-1) === 47 ? [] : [47]), ...value]));
      }
      async function retainOutput(object: Awaited<ReturnType<typeof openFuseFile>>, identity: string) {
        if (!options.effects || !options.retainOutput || outputIdentities.has(identity)) return;
        // Reserve identity admission before yielding: links and independent
        // handles may settle concurrently against the same canonical object.
        outputIdentities.add(identity);
        let output: RetainedReadFile | undefined;
        let closeOutput: (() => Promise<void>) | undefined;
        try {
          output = await options.retainOutput(object);
          closeOutput = output.close.bind(output);
          const outputIdentity = output.identity;
          // Unqualified live retrieval cannot establish cache/resume authority.
          // An explicit identity must designate this exact canonical object;
          // accepting another retain would expose unrelated storage as output.
          if (outputIdentity !== undefined && outputIdentity !== object.ino)
            throw new Error('Output retain identity does not match canonical object');
          output = Object.freeze({ identity: outputIdentity, freshness: output.freshness?.bind(output),
            stat: output.stat.bind(output), read: output.read.bind(output), close: closeOutput });
          options.effects.retain(identity, output);
          identities.get(object.ino)!.retainedOutput = true;
        } catch (error) {
          const cleanup = await Promise.allSettled([Promise.resolve().then(() => closeOutput?.())]);
          options.effects.failRetrieval(identity, cleanup[0].status === 'rejected' ? new AggregateError([error, cleanup[0].reason], 'Output retain failed') : error);
        }
      }
      const access: BoundJobRun['access'] = async (credential, raw) => {
        function admit(raw: JobFileRequest) {
          if (credential !== options.credential || raw.sessionId !== invocation.sessionId || raw.epoch !== invocation.epoch || raw.jobId !== jobId) throw new Error('Unauthorized file callback');
          for (const value of [raw.callbackId, raw.fileId, raw.stage]) if (typeof value !== 'string' || !value.length || value.length > 256) throw new TypeError('Incomplete file callback');
          if ('path' in raw) octets(raw.path);
          if ('destination' in raw) octets(raw.destination);
          if (raw.operation === 'descriptor-acquire') {
            if (!Array.isArray(raw.rights) || raw.rights.length > 4) throw new FsError('EINVAL');
            for (let index = 0; index < raw.rights.length; index++) {
              if (!Object.hasOwn(raw.rights, index) || !['read', 'write', 'seek', 'stat'].includes(raw.rights[index])) throw new FsError('EINVAL');
            }
          }
          if (raw.operation === 'symlink') {
            octets(raw.target);
            if (raw.target.length > maxIo) throw new FsError('EFBIG', { syscall: 'symlink' });
          }
          if (raw.operation === 'create' && raw.flag !== undefined && !['w', 'wx', 'a', 'ax'].includes(raw.flag)) throw new FsError('EINVAL', { syscall: 'create' });
          if (raw.operation === 'create' || raw.operation === 'mkdir') {
            if (raw.mode !== undefined && (!Number.isSafeInteger(raw.mode) || raw.mode < 0 || raw.mode > 0o7777)) throw new FsError('EINVAL', { syscall: raw.operation });
          }
          if (raw.operation === 'path-access' && raw.mode !== undefined
            && (!Number.isSafeInteger(raw.mode) || raw.mode < 0 || raw.mode > 7)) throw new FsError('EINVAL', { syscall: 'access' });
          if (raw.operation === 'capabilities') {
            for (const value of [raw.create, raw.allowDirectory]) if (value !== undefined && typeof value !== 'boolean') throw new FsError('EINVAL', { syscall: 'capabilities' });
          }
          // Enforce transfer admission before retaining/copying the caller's frame.
          // The authenticated transport still owns aggregate queue/wire budgets.
          if (raw.operation === 'write' || raw.operation === 'append' || raw.operation === 'descriptor-write') {
            if (!(raw.bytes instanceof Uint8Array) && (!Array.isArray(raw.bytes) || raw.operation === 'descriptor-write')) throw new FsError('EINVAL');
            const span = raw.bytes instanceof Uint8Array
              ? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'byteLength')!.get!.call(raw.bytes) as number
              : raw.bytes.length;
            if (span > maxIo) throw new FsError('EINVAL');
            if (!(raw.bytes instanceof Uint8Array)) for (let index = 0; index < span; index++) {
              if (!Object.hasOwn(raw.bytes, index)) throw new FsError('EINVAL');
              const byte = raw.bytes[index];
              if (!Number.isInteger(byte) || byte < 0 || byte > 255) throw new FsError('EINVAL');
            }
          }
          if (raw.operation === 'read' || raw.operation === 'descriptor-read') {
            if (!Number.isSafeInteger(raw.maxBytes) || raw.maxBytes < 0 || raw.maxBytes > maxIo) throw new FsError('EINVAL');
          }
        }
        admit(raw);
        if (closed) throw new JobCallbackRecoveryError(invocation.sessionId, invocation.epoch, jobId);
        // Only callback contract fields participate in admission and replay.
        // Private driver extensions may lazily acquire scratch storage; copying
        // them would turn staging into authority or expose speculative failures.
        const callbackFields = ['sessionId', 'epoch', 'jobId', 'callbackId', 'fileId', 'stage',
          'operation', 'fd', 'rights', 'handle', 'maxBytes', 'bytes', 'position', 'path',
          'access', 'flag', 'mode', 'length', 'destination', 'create', 'allowDirectory', 'changes', 'target'];
        const request = structuredClone(Object.fromEntries(callbackFields
          .filter(field => Object.hasOwn(raw, field))
          .map(field => {
            const value = Reflect.get(raw, field);
            // Path/rights/payload carriers authorize only their own indexed
            // values. Private enumerable getters can acquire live dependencies;
            // structuredClone must never evaluate them at this access stage.
            if (['path', 'destination', 'target', 'rights', 'bytes'].includes(field) && Array.isArray(value)) {
              const length = value.length;
              const limit = field === 'rights' ? 4 : field === 'bytes' ? maxIo : 1048576;
              if (length > limit) throw new FsError('EINVAL');
              const owned = Array.from({ length }, (_, index) => {
                if (!Object.hasOwn(value, index)) throw new FsError('EINVAL');
                return value[index];
              });
              // A late dependency or payload appended during indexed copying
              // cannot authorize its truncated prefix or enter the replay ledger.
              if (value.length !== length) throw new FsError('EINVAL');
              return [field, owned];
            }
            return [field, value];
          }))) as JobFileRequest;
        // Copying may observe accessor-backed structural host inputs again.
        // Only the owned, reauthorized frame may enter replay storage or queues.
        admit(request);
        // Binary payload identity is its octets, not the host carrier chosen by
        // a transport on replay. Keep all access metadata in the replay key.
        // Transport object-member order is not file/job identity. Normalize
        // records, including metadata changes, while preserving octet order.
        const body = JSON.stringify('bytes' in request
          ? { ...request, bytes: Array.from(request.bytes) } : request, (_key, value) =>
          value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
        const previous = callbacks.get(request.callbackId);
        if (previous) { if (previous.body !== body) throw new Error('Callback identity conflict'); return structuredClone(await previous.result); }
        if (callbacks.size >= options.maxCallbacks) throw new Error('Callback limit');
        // Independent open descriptions must be able to unblock each other.
        // Live observations and acquisitions must not block a writer that can
        // settle their upstream work. Serialize namespace changes and each handle;
        // descriptor duplicates additionally share their canonical cursor queue.
        const queue = 'handle' in request ? request.handle
          : ['open', 'create', 'descriptor-acquire', 'path-stat', 'path-lstat', 'path-access', 'realpath', 'readlink', 'readdir', 'capabilities'].includes(request.operation)
            ? `observation:${request.callbackId}` : 'namespace';
        const result = (queues.get(queue) ?? Promise.resolve()).then(async () => {
          let releaseEffect: (() => void) | undefined;
          let acquisitionReserved = false;
          const namespaceObservation = namespaceChanges.length;
          try {
          signal.throwIfAborted();
          if (request.operation === 'open' || request.operation === 'create' || request.operation === 'descriptor-acquire') {
            if (handles.size + descriptorOwners.size + closingHandles + acquiringHandles >= options.maxHandles)
              throw new FsError('EMFILE', { syscall: request.operation });
            acquiringHandles++;
            acquisitionReserved = true;
          }
          if (request.operation === 'descriptor-acquire') {
            if (!descriptors) throw new FsError('ENOTSUP');
            const opened = await descriptors.acquire(request.fd, request.rights, signal);
            descriptorOwners.set(opened.handle, request.fileId);
            acquiringHandles--; acquisitionReserved = false;
            return opened;
          }
          if (request.operation === 'descriptor-read' || request.operation === 'descriptor-write'
            || request.operation === 'descriptor-seek' || request.operation === 'descriptor-stat' || request.operation === 'descriptor-close') {
            if (!descriptors || descriptorOwners.get(request.handle) !== request.fileId) throw new FsError('EBADF');
            if (request.operation === 'descriptor-read') return descriptors.read(request.handle, request.maxBytes, signal);
            if (request.operation === 'descriptor-write') return descriptors.write(request.handle, request.bytes, signal);
            if (request.operation === 'descriptor-seek') return descriptors.seek(request.handle, request.position, signal);
            if (request.operation === 'descriptor-stat') return descriptors.stat(request.handle, signal);
            descriptorOwners.delete(request.handle);
            closingHandles++;
            try { return await descriptors.close(request.handle, signal); }
            finally { closingHandles--; }
          }
          const fs = source;
          const effect = (value: Omit<FileEffect, 'sequence'>) => options.effects?.record({ ...value, callbackId: request.callbackId, stage: request.stage });
          // Opens also publish identity observations. Reserve their receipt
          // before acquisition so concurrent observations cannot consume the
          // slot promised to an already admitted canonical mutation.
          if (['open', 'create', 'mkdir', 'rmdir', 'write', 'append', 'truncate', 'metadata', 'rename', 'unlink', 'link', 'symlink'].includes(request.operation)) {
            releaseEffect = options.effects?.reserve(request.operation === 'write' || request.operation === 'append' ? request.bytes.length : 0);
          }
          if (request.operation === 'rmdir') {
            const removedPath = Array.from(path(request.path).bytes());
            await rmdirFusePath(fs, path(request.path), { signal });
            namespaceChanges.push({ callbackId: request.callbackId, path: removedPath });
            effect({ operation: 'rmdir', path: removedPath });
            for (const value of handles.values()) if (JSON.stringify(value.path) === JSON.stringify(removedPath)) value.path = undefined;
            return;
          }
          if (request.operation === 'symlink') {
            if (!fs.symlink) throw new FsError('ENOTSUP', { syscall: 'symlink' });
            const destination = path(request.path);
            const parent = await resolveFuseParent(fs, destination, { signal });
            try {
              const entry = await fs.symlink(parent.ino, parent.name, Uint8Array.from(request.target), { signal, ancestors: parent.ancestors });
              await fs.forget(entry.ino, 1);
            } finally { await parent.forget(); }
            const linkedPath = Array.from(destination.bytes());
            namespaceChanges.push({ callbackId: request.callbackId, path: linkedPath });
            for (const value of handles.values()) if (JSON.stringify(value.path) === JSON.stringify(linkedPath)) value.path = undefined;
            effect({ operation: 'symlink', path: linkedPath, target: request.target });
            return;
          }
          if (request.operation === 'mkdir') {
            await mkdirFusePath(fs, path(request.path), { signal, ...(request.mode === undefined ? {} : { mode: request.mode }) });
            namespaceChanges.push({ callbackId: request.callbackId, path: Array.from(path(request.path).bytes()) });
            effect({ operation: 'mkdir', path: Array.from(path(request.path).bytes()), ...(request.mode === undefined ? {} : { mode: request.mode }) }); return;
          }
          if (request.operation === 'open' || request.operation === 'create') {
            if (request.access !== undefined && !['read', 'write', 'readwrite'].includes(request.access)) throw new TypeError('Invalid file access');
            let created: Awaited<ReturnType<NonNullable<FuseFileSystem['create']>>> | undefined;
            let truncated = false;
            let failedCleanup: { reason: unknown } | undefined;
            let object: Awaited<ReturnType<typeof openFuseFile>>;
            try {
              const acquisition = new Proxy(Object.create(fs) as FuseFileSystem, {
                get(_target, key) {
                  const value = Reflect.get(fs, key, fs);
                  if (key === 'release') return async (...args: Parameters<FuseFileSystem['release']>) => {
                    try { await value.apply(fs, args); }
                    catch (reason) { failedCleanup = { reason }; throw reason; }
                  };
                  if (key === 'create' && value) return async (...args: Parameters<NonNullable<FuseFileSystem['create']>>) => {
                    created = await fs.create!(...args);
                    return created;
                  };
                  if (key === 'setattr' && value) return async (...args: Parameters<NonNullable<FuseFileSystem['setattr']>>) => {
                    const attr = await fs.setattr!(...args);
                    truncated = true;
                    return attr;
                  };
                  return typeof value === 'function' ? value.bind(fs) : value;
                },
              });
              object = await openFuseFile(acquisition, path(request.path), {
                flag: request.operation === 'open' ? 'r' : request.flag ?? 'w',
                access: request.access ?? (request.operation === 'create' ? 'readwrite' : 'read'),
                ...(request.operation === 'create' && request.mode !== undefined ? { mode: request.mode } : {}), signal,
              });
            } catch (error) {
              // The primitive can settle before cancellation or receipt admission
              // fails. The helper owns cleanup; this binding owns the effects.
              let creation: 'created' | 'opened' | 'truncated' | undefined;
              try { creation = created?.creation; } catch { /* No readable receipt. */ }
              if (creation === 'created') {
                namespaceChanges.push({ callbackId: request.callbackId, path: Array.from(path(request.path).bytes()) });
                effect({ operation: 'created', path: Array.from(path(request.path).bytes()) });
              } else if (creation === 'truncated' || truncated) {
                effect({ operation: 'truncate', path: Array.from(path(request.path).bytes()), length: '0' });
              }
              if (failedCleanup) throw new AggregateError([error, failedCleanup.reason], 'Rejected object cleanup failed', { cause: error });
              throw error;
            }
            let creation: typeof object.creation | undefined;
            try {
              if (request.operation === 'create') {
                creation = truncated ? 'truncated' : object.creation;
                if (creation === 'created') namespaceChanges.push({ callbackId: request.callbackId, path: Array.from(path(request.path).bytes()) });
              }
              if (object.attr.type !== 'file' && object.attr.type !== 'directory') throw new FsError('ENOTSUP', { syscall: request.operation });
              if (request.operation === 'create') {
                const flag = request.flag ?? 'w';
                if (creation !== 'created' && !(flag === 'w' && creation === 'truncated')
                  && !(flag === 'a' && creation === 'opened')) throw new FsError('EIO', { syscall: 'create' });
              }
            } catch (error) {
              // Refusing the receipt cannot undo an already settled mutation.
              // Cleanup still owns the native acquisition after admission fails.
              let failure = error;
              try {
                if (creation === 'truncated') effect({ operation: 'truncate', path: Array.from(path(request.path).bytes()), length: '0' });
                else if (creation === 'created') effect({ operation: 'created', path: Array.from(path(request.path).bytes()) });
              } catch (error) { failure = error; }
              try { await object.release(); }
              catch (cleanup) { throw new AggregateError([failure, cleanup], 'Rejected object cleanup failed', { cause: failure }); }
              throw failure;
            }
            const handle = crypto.randomUUID();
            let correlation = identities.get(object.ino);
            if (!correlation) {
              correlation = { id: crypto.randomUUID(), references: 0, retainedOutput: false };
              identities.set(object.ino, correlation);
            }
            correlation.references++;
            const identity = correlation.id;
            const openedPath = Array.from(path(request.path).bytes());
            // A delayed open retains its object even if the namespace changes
            // before it returns. Its former spelling cannot locate later writes.
            const changedDuringOpen = namespaceChanges.slice(namespaceObservation).some(change =>
              change.callbackId !== request.callbackId && (change.path === undefined
                || change.path.every((byte, i) => openedPath[i] === byte)
                && (openedPath.length === change.path.length || openedPath[change.path.length] === 47)));
            // A fresh canonical open can prove that a prior retained object no
            // longer occupies this spelling. Its IO remains on the old identity.
            if (!changedDuringOpen) for (const value of handles.values()) if (value.identity !== identity && JSON.stringify(value.path) === JSON.stringify(openedPath)) value.path = undefined;
            handles.set(handle, { fileId: request.fileId, object, identity, access: request.access ?? (request.operation === 'create' ? 'readwrite' : 'read'), path: changedDuringOpen ? undefined : openedPath, reads: new AbortController() });
            acquiringHandles--; acquisitionReserved = false;
            // Overlapping namespace callbacks retire the acquisition spelling;
            // the retain still proves the created/truncated/opened identity.
            const effectPath = changedDuringOpen ? undefined : openedPath;
            if (creation === 'truncated') effect({ operation: 'truncate', path: effectPath, object: identity, length: '0' });
            else if (creation === 'created') effect({ operation: 'created', path: effectPath, object: identity });
            // Preserve the initial namespace observation even before this
            // identity becomes an output. A later rename can retire the handle
            // spelling before its first write. Projection promotes only
            // identities with settled mutations, so untouched inputs stay out.
            else effect({ operation: 'open', path: effectPath, object: identity });
            if (request.operation === 'create' || (request.access && request.access !== 'read')) await retainOutput(object, identity);
            signal.throwIfAborted();
            return { handle, object: identity };
          }
          if (request.operation === 'rename') {
            if (!fs.rename) throw new FsError('ENOTSUP', { syscall: 'rename' });
            await renameFusePath(fs, path(request.path), path(request.destination), { signal });
            const source = Array.from(path(request.path).bytes()); const destination = Array.from(path(request.destination).bytes());
            const samePath = JSON.stringify(source) === JSON.stringify(destination);
            if (!samePath) namespaceChanges.push({ callbackId: request.callbackId });
            // Namespace settlement does not identify the former pathname's
            // occupant. An external writer may have replaced it since our open.
            effect({ operation: 'rename', path: source, destination, ...(samePath ? { moved: false } : {}) });
            // Literal paths cannot prove which aliases traverse a moved parent
            // or displaced entry. Keep every retain and its live methods, but
            // retire unverified path hints, including delayed acquisitions.
            if (!samePath) for (const value of handles.values()) value.path = undefined;
            return samePath ? { moved: false } : undefined;
          }
          if (request.operation === 'unlink') {
            if (!fs.unlink) throw new FsError('ENOTSUP', { syscall: 'unlink' });
            await removeFusePath(fs, path(request.path), { signal });
            const source = Array.from(path(request.path).bytes());
            namespaceChanges.push({ callbackId: request.callbackId });
            effect({ operation: 'unlink', path: source });
            for (const value of handles.values()) value.path = undefined;
            return;
          }
          if (request.operation === 'readdir') {
            if (!fs.readdir) throw new FsError('ENOTSUP', { syscall: 'readdir' });
            const listing: { name: number[]; type: string }[] = [];
            let bytes = 0;
            for await (const entry of iterateFuseDirectory(fs, path(request.path), { signal, maxEntries, maxBytes: maxIo })) {
              if (entry.name.length > maxIo - bytes) throw new FsError('EFBIG', { syscall: 'readdir' });
              bytes += entry.name.length;
              listing.push({ name: Array.from(entry.name), type: entry.type });
            }
            return listing;
          }
          if (request.operation === 'capabilities') {
            const target = request.create
              ? await resolveFusePublicationTarget(fs, path(request.path), { signal })
              : await resolveFusePath(fs, path(request.path), { signal });
            let writable = true, readOnly = false;
            try {
              await fs.access('ino' in target ? target.ino : target.entry?.ino ?? target.parent, 2, { signal });
            } catch (error) {
              signal.throwIfAborted();
              if (!isFsError(error, 'EROFS') && !isFsError(error, 'EACCES')) throw error;
              writable = false;
              readOnly = isFsError(error, 'EROFS');
            } finally { await target.forget(); }
            // Native operation presence grants only its own primitive. Compound
            // publication and provider guarantees are admitted by each operation.
            const observed = {
              readOnly,
              read: true, streamingRead: true, retainedRead: true, readdir: true,
              stat: true, access: true, realpath: true, readlink: true,
              write: writable && !!fs.create && !!fs.write, append: writable && !!fs.create && !!fs.append,
              streamingWrite: writable && !!fs.create && !!fs.write, streamingAppend: writable && !!fs.create && !!fs.append,
              descriptorWriteStream: writable && !!fs.create && !!fs.write, exclusiveCreate: writable && !!fs.create,
              truncate: writable && !!fs.setattr, retainedResize: writable && !!fs.setattr,
              mkdir: writable && !!fs.mkdir, remove: writable && !!fs.unlink, removeDirectory: writable && !!fs.rmdir,
              rename: writable && !!fs.rename, symlinks: writable && !!fs.symlink, hardlinks: writable && !!fs.link,
              randomAccessWrite: writable && !!fs.write,
            };
            if (new TextEncoder().encode(JSON.stringify(observed)).length > maxIo) throw new FsError('EFBIG');
            return observed;
          }
          if (request.operation === 'readlink' || request.operation === 'path-access'
            || request.operation === 'realpath' || request.operation === 'path-stat' || request.operation === 'path-lstat') {
            const entry = await resolveFusePath(fs, path(request.path), {
              signal, followFinal: request.operation !== 'readlink' && request.operation !== 'path-lstat',
            });
            try {
              if (request.operation === 'path-access') return await fs.access(entry.ino, request.mode ?? 0, { signal });
              if (request.operation === 'realpath' || request.operation === 'readlink') {
                const bytes = request.operation === 'realpath' ? entry.canonicalPath.bytes() : await fs.readlink(entry.ino, { signal });
                if (Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)!.get!.call(bytes) !== 'Uint8Array')
                  throw new FsError('EIO', { syscall: request.operation });
                const span = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'byteLength')!.get!.call(bytes) as number;
                if (span > maxIo) throw new FsError('EFBIG', { syscall: request.operation });
                if (!span || Uint8Array.prototype.includes.call(bytes, 0)) throw new FsError('EIO', { syscall: request.operation });
                return Array.from(new Uint8Array(bytes));
              }
              return admitCanonicalMetadata(await fs.getattr(entry.ino, undefined, { signal }), request.operation === 'path-lstat' ? 'lstat' : 'stat');
            } finally { await entry.forget(); }
          }
          const retained = handles.get(request.handle);
          if (!retained || retained.fileId !== request.fileId) throw new FsError('EBADF');
          const object = retained.object;
          if (request.operation === 'close') {
            handles.delete(request.handle);
            closingHandles++;
            try { return await object.release(); }
            finally {
              closingHandles--;
              const correlation = identities.get(object.ino)!;
              if (--correlation.references === 0 && !correlation.retainedOutput) identities.delete(object.ino);
            }
          }
          if (request.operation === 'stat') {
            const observed = admitCanonicalMetadata(await fs.getattr(object.ino, object.fh, { signal }), 'stat');
            if (observed.type !== object.attr.type) throw new FsError('EIO', { syscall: 'stat' });
            // Object correlation comes from the admitted retain. Backend identity
            // scopes and device/inode pairs cannot grant wire authority.
            return observed;
          }
          if (request.operation === 'read') {
            if (retained.access === 'write') throw new FsError('EBADF');
            if (!Number.isSafeInteger(request.maxBytes) || request.maxBytes < 0 || request.maxBytes > maxIo) throw new FsError('EINVAL');
            const readSignal = AbortSignal.any([signal, reads.signal, retained.reads.signal]);
            readSignal.throwIfAborted();
            const bytes = await fs.read(object.ino, object.fh, decodeFileOffset(request.position), request.maxBytes, { signal: readSignal });
            if (!(bytes instanceof Uint8Array)) throw new FsError('EIO', { syscall: 'read' });
            const span = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'byteLength')!.get!.call(bytes) as number;
            if (span > request.maxBytes) throw new FsError('EIO', { syscall: 'read' });
            return new Uint8Array(bytes);
          }
          if (request.operation === 'write' || request.operation === 'append') {
            if (retained.access === 'read') throw new FsError('EBADF');
            if (!(request.bytes instanceof Uint8Array) && !Array.isArray(request.bytes)) throw new FsError('EINVAL');
            if (request.bytes.length > maxIo) throw new FsError('EINVAL');
            if (!(request.bytes instanceof Uint8Array)) for (const n of request.bytes) if (!Number.isInteger(n) || n < 0 || n > 255) throw new FsError('EINVAL');
            const owned = Uint8Array.from(request.bytes);
            let count: number;
            if (request.operation === 'append') {
              if (!fs.append) throw new FsError('ENOTSUP', { syscall: 'append' });
              count = (await fs.append(object.ino, object.fh, owned, { signal })).count;
            } else {
              if (!fs.write) throw new FsError('ENOTSUP', { syscall: 'write' });
              count = await fs.write(object.ino, object.fh, decodeFileOffset(request.position), owned, { signal });
            }
            if (!Number.isSafeInteger(count) || count < 0 || count > request.bytes.length) throw new FsError('EIO', { syscall: request.operation });
            effect({ operation: request.operation, object: retained.identity, path: retained.path, ...(request.operation === 'write' ? { position: request.position } : {}), bytes: Array.from(request.bytes).slice(0, count), count });
            return count;
          }
          if (request.operation === 'truncate') {
            if (retained.access === 'read') throw new FsError('EBADF');
            if (!fs.setattr) throw new FsError('ENOTSUP', { syscall: 'truncate' });
            await fs.setattr(object.ino, { size: decodeFileOffset(request.length) }, object.fh, { signal });
            effect({ operation: 'truncate', object: retained.identity, path: retained.path, length: request.length });
            return;
          }
          if (request.operation === 'metadata') {
            if (!fs.setattr) throw new FsError('ENOTSUP');
            await fs.setattr(object.ino, decodeObjectMetadata(request.changes), object.fh, { signal });
            effect({ operation: 'metadata', object: retained.identity, path: retained.path, changes: request.changes });
            await retainOutput(object, retained.identity);
            return;
          }
          if (request.operation === 'link') {
            if (!fs.link) throw new FsError('ENOTSUP', { syscall: 'link' });
            const destination = path(request.destination);
            const parent = await resolveFuseParent(fs, destination, { signal });
            try {
              const linked = await fs.link(object.ino, parent.ino, parent.name, { signal, ancestors: parent.ancestors });
              await fs.forget(linked.ino, 1);
            } finally { await parent.forget(); }
            const linkedPath = Array.from(destination.bytes());
            namespaceChanges.push({ callbackId: request.callbackId, path: linkedPath });
            // A settled link proves which object occupies this new spelling.
            // Other retained identities still live, but their old path hint may
            // have become stale through an external namespace operation.
            for (const value of handles.values()) if (value.identity !== retained.identity && JSON.stringify(value.path) === JSON.stringify(linkedPath)) value.path = undefined;
            effect({ operation: 'link', object: retained.identity, destination: linkedPath });
            await retainOutput(object, retained.identity);
            return;
          }
          throw new FsError('ENOTSUP');
          } finally {
            if (acquisitionReserved) acquiringHandles--;
            releaseEffect?.();
          }
        }).then(value => structuredClone(value));
        callbacks.set(request.callbackId, { body, result });
        const settled = result.catch(() => {});
        queues.set(queue, settled);
        pending.add(settled);
        void settled.then(() => {
          pending.delete(settled);
          if (queues.get(queue) === settled) queues.delete(queue);
        });
        // Publish replay and cursor barriers before abort listeners can reenter.
        // Waiting to cancel inside the queued close deadlocks behind an idle
        // upstream read. Only the authenticated owner can retire this consumer.
        if (request.operation === 'descriptor-close' && descriptorOwners.get(request.handle) === request.fileId)
          descriptors?.retireReads(request.handle);
        if (request.operation === 'close') {
          const retained = handles.get(request.handle);
          if (retained?.fileId === request.fileId) retained.reads.abort(new FsError('EBADF'));
        }
        return structuredClone(await result);
      };
      let primary: { cause: unknown } | undefined;
      const dispose = async () => {
        closed = true;
        reads.abort(new FsError('EBADF'));
        descriptors?.retireReads();
        await Promise.all([...pending]);
        const cleanup = await Promise.allSettled([...handles.values()].map(({ object }) => Promise.resolve().then(() => object.release())));
        cleanup.push(...await Promise.allSettled([...endpointLeases].map(lease => lease.close())));
        cleanup.push(...await Promise.allSettled([descriptors?.dispose()]));
        descriptorOwners.clear();
        handles.clear(); callbacks.clear(); identities.clear(); queues.clear();
        if (acquiredWorkspace) cleanup.push(...await Promise.allSettled([Promise.resolve().then(() => options.release?.(workspace ?? acquiredWorkspace!, acquiredWorkspace!))]));
        const failures = cleanup.filter(result => result.status === 'rejected');
        if (failures.length) {
          const error = new AggregateError([...(primary ? [primary.cause] : []), ...failures.map(result => result.reason)], 'Job handle cleanup failed', primary);
          throw options.effects ? new JobEffectsError(error, options.effects.inspect()) : error;
        }
      };
      try {
        // Own the acquisition before snapshot admission can fail. Cancellation
        // during preparation still retires the late workspace and keeps its cause.
        acquiredWorkspace = await options.prepare(structuredClone(invocation), signal);
        signal.throwIfAborted();
        const acquired = acquiredWorkspace;
        // Snapshot the public binding, not private driver capabilities. Retain
        // those capabilities for release without letting mutable IDs redirect it.
        const snapshot = () => {
          // Observe each public field once. Reading it again after admission
          // could replace a stale revision or incomplete tree with a ready one.
          const publicFields = [...fields, 'cwd', 'originalArgv', 'state', 'entries', 'readiness'];
          const publicDescriptors = Object.fromEntries(publicFields
            .map(key => [key, Object.getOwnPropertyDescriptor(acquired, key)]));
          const observed = Object.fromEntries(publicFields.map(key => [key, Reflect.get(acquired, key)])) as unknown as ReadyJobWorkspace;
          const entryCount = observed.entries?.length;
          const entryRecords: ReadyJobWorkspace['entries'][number][] = [];
          const entryDescriptors: Record<string, PropertyDescriptor | undefined>[] = [];
          const entrySlots: (PropertyDescriptor | undefined)[] = [];
          // Private driver accessors may acquire scratch storage or do advisory
          // work. They are not admission evidence and must never run as part of
          // startup or revalidation. Preserve inert extension values for cleanup;
          // the exact acquired capability remains the second release argument.
          const extensions = Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(acquired))
            .filter(([key, descriptor]) => !publicFields.includes(key) && descriptor.enumerable && 'value' in descriptor)
            .map(([key, descriptor]) => [key, descriptor.value]));
          const captured = { ...extensions, ...observed, ...structuredClone({
            ...Object.fromEntries(fields.map(field => [field, observed[field]])),
            ...ownNativeProcessView(observed.cwd, observed.originalArgv, processLimits),
            state: observed.state,
            // Records may also contain lazy acquisition/failure capabilities.
            // Read only the metadata used to admit the starting tree, both now
            // and after live validation; speculative payloads are not evidence.
            // Driver iterators and inherited slots cannot replace the records
            // belonging to the acquired starting tree.
            entries: Array.isArray(observed.entries) ? Array.from({ length: observed.entries.length }, (_, index) => {
              if (!Object.hasOwn(observed.entries, index)) throw new Error('Incomplete or stale job materialization');
              entrySlots.push(Object.getOwnPropertyDescriptor(observed.entries, index));
              const entry = observed.entries[index];
              entryRecords.push(entry);
              if (!entry) return entry;
              entryDescriptors[index] = Object.fromEntries(['state', 'kind', 'index']
                .map(key => [key, Object.getOwnPropertyDescriptor(entry, key)]));
              const { state, kind } = entry;
              // Manifest indexes are required-work identity, not advisory
              // acquisition payload. Never inspect speculative index accessors.
              const manifestIndex = kind === undefined || kind === 'required' ? entry.index : undefined;
              return { state, ...(kind === undefined ? {} : { kind }), ...(manifestIndex === undefined ? {} : { index: manifestIndex }) };
            }) : observed.entries,
            readiness: snapshotReadiness(observed.readiness),
          }) };
          // Later metadata observations must not replace an earlier binding
          // field or either ledger. Inspect property descriptors without invoking
          // driver getters again: a second getter result is not fresh authority.
          for (const key of publicFields) {
            if (!unchangedMetadata(acquired, key, publicDescriptors[key], Reflect.get(observed, key)))
              throw new Error('Incomplete or stale job materialization');
          }
          // A metadata accessor can add required work while either ledger is
          // copied. Never admit a prefix as the complete installed tree.
          if (observed.entries?.length !== entryCount) throw new Error('Incomplete or stale job materialization');
          for (let index = 0; index < entryRecords.length; index++) {
            const record = entryRecords[index];
            if (!unchangedMetadata(observed.entries, String(index), entrySlots[index], record))
              throw new Error('Incomplete or stale job materialization');
            if (!record) continue;
            const entry = captured.entries[index];
            // Advisory indexes are acquisition payloads, not startup evidence.
            const keys = entry.kind === undefined || entry.kind === 'required'
              ? ['state', 'kind', 'index'] as const : ['state', 'kind'] as const;
            for (const key of keys) {
              if (!unchangedMetadata(record, key, entryDescriptors[index][key], entry[key]))
                throw new Error('Incomplete or stale job materialization');
            }
          }
          return captured;
        };
        workspace = snapshot();
        signal.throwIfAborted();
        assertRequiredReadiness(workspace.readiness);
        if (fields.some(field => workspace![field] !== invocation[field]) || workspace.state !== 'ready'
          || !completeStartingEntries(workspace.entries)
          || JSON.stringify(workspace.cwd) !== JSON.stringify(invocation.cwd)
          || JSON.stringify(workspace.originalArgv) !== JSON.stringify(invocation.originalArgv)) throw new Error('Incomplete or stale job materialization');
        if (options.validate) {
          await options.validate({ workspace: acquired, invocation: structuredClone(invocation), signal });
          signal.throwIfAborted();
          const current = snapshot();
          assertRequiredReadiness(current.readiness, workspace.readiness);
          // Revalidation may observe drift, but cannot replace the pinned binding
          // or remove required entries to manufacture a complete starting tree.
          if (fields.some(field => current[field] !== workspace![field])
            || current.state !== 'ready'
            || !completeStartingEntries(current.entries)
            || JSON.stringify(current.cwd) !== JSON.stringify(workspace.cwd)
            || JSON.stringify(current.originalArgv) !== JSON.stringify(workspace.originalArgv)
            || requiredEntryIdentity(current.entries) !== requiredEntryIdentity(workspace.entries))
            throw new Error('Incomplete or stale job materialization');
          workspace = current;
        }
        // Reading the driver's live readiness can itself observe lease loss.
        // Finish that admission work before checking cancellation at launch.
        signal.throwIfAborted();
        const result = await options.run({ jobId, invocation: structuredClone(invocation), readiness: structuredClone(workspace.readiness), signal, access, openEndpoint });
        const exitCode = result?.exitCode;
        if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255) throw new TypeError('Invalid native exit status');
        // Completion is also the effect barrier: stop admitting callbacks before
        // draining those already accepted. Their canonical effects remain live
        // and acknowledged individually, regardless of the native exit code.
        closed = true;
        reads.abort(new FsError('EBADF'));
        descriptors?.retireReads();
        await Promise.all([...pending]);
        options.effects?.settle({ state: 'exited', exitCode });
        signal.throwIfAborted();
        return { exitCode };
      } catch (cause) {
        primary = { cause };
        closed = true;
        reads.abort(new FsError('EBADF'));
        descriptors?.retireReads();
        await Promise.all([...pending]);
        if (options.effects?.inspect().native.state === 'running') options.effects.settle({ state: signal.aborted ? 'cancelled' : 'failed', error: cause instanceof Error ? cause.message : String(cause) });
        throw options.effects ? new JobEffectsError(cause, options.effects.inspect()) : cause;
      } finally {
        await dispose();
      }
    },
  };
}
