import { registerFuseIdentity } from "../fuse-identity.js";
import { FsError } from '../../contracts/errors.js';
import type { FileStat, FileSystem, FsOptions, ConditionalRemoveEntryOptions } from '../../contracts/filesystem.js';
import { collectBytes, readBytes } from '../../contracts/io.js';
import { dirname, normalizePath, validatePath } from '../../contracts/virtual-path.js';
import { withObjectFileDescriptors, type ObjectFileVersion, type ObjectFileDescriptorOptions } from '../object-publication/index.js';
import type { S3Transport } from './transport.js';
import { admitManifest } from './manifest-admission.js';
import type { FuseFileSystem, FuseInode, FuseFileHandle, FuseDirectoryHandle, FuseRevision, FuseStat, FuseDirectoryEntry, FuseMutationOptions, FuseTreeCleanup } from '../../contracts/fuse.js';
import { BytePath, fileOffset } from '../../contracts/object.js';

export interface S3NamespaceOptions extends ObjectFileDescriptorOptions {
  readonly client: S3Transport;
  readonly bucket: string;
  readonly key: string;
  readonly maxBytes?: number;
  readonly maxEntries?: number;
  readonly maxManifestBytes?: number;
  readonly maxAttempts?: number;
}

interface NamespaceNode {
  ino: number;
  revision: number;
  type: 'file' | 'directory';
  mode: number;
  time: number;
  bytes: number[];
}

interface Namespace {
  version: 1;
  identity: string;
  nextInode: number;
  nodes: Record<string, NamespaceNode>;
}

function limit(value: number | undefined): number {
  if (value === undefined || value === Infinity) return Infinity;
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError('Invalid S3 namespace limit');
  return value;
}

export async function createS3NamespaceFileSystem(options: S3NamespaceOptions): Promise<FileSystem> {
  options = { ...options };
  const client = options.client;
  if (client?.capabilities?.conditionalPut !== true || client.capabilities.streamingRead !== true || !client.getObjectStream) throw new FsError('ENOTSUP', { message: 'S3 namespaces require verified conditional PUT and bounded streaming reads' });
  if (![options.bucket, options.key].every(value => typeof value === 'string' && value.length > 0 && !value.includes('\0'))) throw new TypeError('An explicit S3 bucket and manifest key are required');
  const maxBytes = limit(options.maxBytes);
  const maxEntries = limit(options.maxEntries);
  const maxManifestBytes = limit(options.maxManifestBytes);
  const maxAttempts = limit(options.maxAttempts);
  const descriptorOptions = options;
  const chunkBytes = options.chunkBytes ?? 65536;
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1) throw new RangeError('Invalid S3 namespace chunk size');
  for (const key of ['maxStagedBytes', 'maxStagedPages', 'maxFileBytes', 'maxOpenFiles'] as const) {
    if (options[key] !== undefined) limit(options[key]);
  }
  const object = Object.freeze({ Bucket: options.bucket, Key: options.key });
  const scope = Object.freeze({});
  let identity: string | undefined;
  const path = (value: string) => {
    validatePath(value);
    if (!value) throw new FsError('ENOENT');
    return normalizePath(value);
  };
  const entryPath = (value: string) => {
    const name = path(value);
    const terminal = value.split('/').filter(Boolean).at(-1);
    if (terminal === '.' || terminal === '..') throw new FsError('EINVAL');
    return name;
  };
  const status = (error: unknown) => (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
  const validate = (value: any): Namespace => {
    if (!value || value.version !== 1 || typeof value.identity !== 'string' || value.identity.length < 1 || value.identity.length > 128
      || Object.keys(value).length !== 4 || !Object.keys(value).every(key => ['version', 'identity', 'nextInode', 'nodes'].includes(key))
      || identity !== undefined && value.identity !== identity || !Number.isSafeInteger(value.nextInode) || value.nextInode < 2
      || !value.nodes || typeof value.nodes !== 'object' || Array.isArray(value.nodes)) throw new FsError('EIO', { message: 'Invalid or replaced S3 namespace' });
    const entries = Object.entries(value.nodes) as [string, NamespaceNode][];
    if (entries.length > maxEntries) throw new FsError('ENOSPC');
    const inodes = new Set<number>();
    let size = 0;
    for (const [name, node] of entries) {
      if (path(name) !== name || !node || !['file', 'directory'].includes(node.type) || !Array.isArray(node.bytes)
        || Object.keys(node).length !== 6 || !Object.keys(node).every(key => ['ino', 'revision', 'type', 'mode', 'time', 'bytes'].includes(key))
        || !Number.isSafeInteger(node.ino) || node.ino < 1 || node.ino >= value.nextInode || inodes.has(node.ino)
        || !Number.isSafeInteger(node.revision) || node.revision < 1 || !Number.isSafeInteger(node.mode) || node.mode < 0 || node.mode > 0o7777
        || !Number.isFinite(node.time) || node.type === 'directory' && node.bytes.length !== 0) throw new FsError('EIO', { message: 'Invalid S3 namespace entry' });
      inodes.add(node.ino);
      size += node.bytes.length;
      if (size > maxBytes) throw new FsError('ENOSPC');
      if (node.bytes.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) throw new FsError('EIO');
      if (name !== '/' && value.nodes[dirname(name)]?.type !== 'directory') throw new FsError('EIO', { message: 'Disconnected S3 namespace entry' });
    }
    if (value.nodes['/']?.type !== 'directory' || value.nodes['/'].ino !== 1) throw new FsError('EIO');
    return value as Namespace;
  };
  const read = async (forwarded: FsOptions = {}) => {
    forwarded.signal?.throwIfAborted();
    try {
      const response = await client.getObjectStream!(object, forwarded.signal ? { abortSignal: forwarded.signal } : {});
      const body = await collectBytes(admitManifest(response.Body, { maxManifestBytes, maxEntries, maxBytes, ...(forwarded.signal ? { signal: forwarded.signal } : {}) }), { ...forwarded, maxBytes: maxManifestBytes });
      if (typeof response.ETag !== 'string' || !response.ETag || response.ETag.startsWith('W/')) throw new FsError('EIO', { message: 'S3 namespace requires a strong object validator' });
      let decoded;
      try { decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); }
      catch { throw new FsError('EIO', { message: 'Invalid S3 namespace encoding' }); }
      return { value: validate(decoded), etag: response.ETag };
    } catch (error) {
      forwarded.signal?.throwIfAborted();
      if (error instanceof FsError || status(error) === 404 && identity === undefined) throw error;
      throw new FsError('EIO', { message: 'S3 namespace read failed' });
    }
  };
  const commit = async (value: Namespace, etag: string | undefined, forwarded: FsOptions) => {
    validate(value);
    let encodedBound = 256 + value.identity.length * 6;
    for (const [name, node] of Object.entries(value.nodes)) encodedBound += 256 + name.length * 6 + node.bytes.length * 4;
    if (encodedBound > maxManifestBytes) throw new FsError('EFBIG');
    const body = new TextEncoder().encode(JSON.stringify(value));
    if (body.length > maxManifestBytes) throw new FsError('EFBIG');
    forwarded.signal?.throwIfAborted();
    try {
      await client.putObject({ ...object, Body: body, ...(etag === undefined ? { IfNoneMatch: '*' as const } : { IfMatch: etag }) }, forwarded.signal ? { abortSignal: forwarded.signal } : {});
      return true;
    } catch (error) {
      forwarded.signal?.throwIfAborted();
      if (status(error) === 412 || status(error) === 409) return false;
      throw new FsError('EIO', { message: 'S3 namespace commit could not be confirmed' });
    }
  };
  for (let attempt = 0; identity === undefined && attempt < maxAttempts; attempt++) {
    try { identity = (await read()).value.identity; }
    catch (error) {
      if (status(error) !== 404) throw error;
      const initial: Namespace = { version: 1, identity: crypto.randomUUID(), nextInode: 2, nodes: {
        '/': { ino: 1, revision: 1, type: 'directory', mode: 0o755, time: Date.now(), bytes: [] },
      } };
      if (await commit(initial, undefined, {})) identity = initial.identity;
    }
  }
  if (identity === undefined) throw new FsError('EAGAIN');
  const mutate = async <Value>(forwarded: FsOptions, action: (value: Namespace) => Value): Promise<Value> => {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const current = await read(forwarded);
      const result = action(current.value);
      if (await commit(current.value, current.etag, forwarded)) return result;
    }
    throw new FsError('EAGAIN', { message: 'S3 namespace conditional retry limit exceeded' });
  };
  const entry = (value: Namespace, name: string) => {
    const node = value.nodes[name];
    if (!node) throw new FsError('ENOENT', { path: name });
    return node;
  };
  const directory = (value: Namespace, name: string) => {
    const node = entry(value, name);
    if (node.type !== 'directory') throw new FsError('ENOTDIR', { path: name });
    return node;
  };
  const stat = (node: NamespaceNode): FileStat => Object.freeze({ type: node.type, size: node.bytes.length,
    mode: (node.type === 'file' ? 0o100000 : 0o040000) | node.mode, mtimeMs: node.time, atimeMs: node.time, ctimeMs: node.time,
    identityScope: scope, ino: node.ino, revision: node.revision });
  const create = (value: Namespace, name: string, type: NamespaceNode['type'], mode: number) => {
    directory(value, dirname(name));
    if (value.nodes[name]) throw new FsError('EEXIST', { path: name });
    if (Object.keys(value.nodes).length >= maxEntries || !Number.isSafeInteger(value.nextInode + 1)) throw new FsError('ENOSPC');
    const node = { ino: value.nextInode++, revision: 1, type, mode, time: Date.now(), bytes: [] };
    value.nodes[name] = node;
    return node;
  };
  const resolveName = (value: Namespace, input: string, allowMissing = false, newDirectory = false, parentMode?: number) => {
    path(input);
    const components = input.split('/').filter(Boolean);
    let current = '/';
    for (let index = 0; index < components.length; index++) {
      directory(value, current);
      const component = components[index]!;
      if (component === '.') continue;
      if (component === '..') { current = dirname(current); continue; }
      current = (current === '/' ? '' : current) + '/' + component;
      if (!value.nodes[current]) {
        if (index + 1 < components.length && parentMode !== undefined) create(value, current, 'directory', parentMode);
        else if (index + 1 < components.length || !allowMissing) throw new FsError('ENOENT', { path: current });
      }
    }
    if (input.endsWith('/')) {
      if (value.nodes[current]) directory(value, current);
      else if (!newDirectory) throw new FsError('ENOTDIR');
    }
    return current;
  };
  const write = (value: Namespace, name: string, data: Uint8Array, exclusive = false, mode = 0o644, append = false) => {
    let node = value.nodes[name];
    if (node && exclusive) throw new FsError('EEXIST', { path: name });
    node ??= create(value, name, 'file', mode);
    if (node.type !== 'file') throw new FsError('EISDIR', { path: name });
    const otherBytes = Object.values(value.nodes).reduce((size, current) => size + (current === node ? 0 : current.bytes.length), 0);
    if (data.length + (append ? node.bytes.length : 0) > maxBytes - otherBytes) throw new FsError('ENOSPC');
    node.bytes = append ? [...node.bytes, ...data] : Array.from(data);
    node.revision++;
    node.time = Date.now();
    return node;
  };
  const remove = (value: Namespace, name: string, recursive: boolean, required?: NamespaceNode['type']) => {
    if (name === '/') throw new FsError('EBUSY');
    const node = entry(value, name);
    if (required && node.type !== required) throw new FsError(required === 'file' ? 'EISDIR' : 'ENOTDIR');
    const children = Object.keys(value.nodes).filter(candidate => candidate.startsWith(name + '/'));
    if (children.length && !recursive) throw new FsError('ENOTEMPTY');
    for (const child of children) delete value.nodes[child];
    delete value.nodes[name];
  };
  const conditionalRemove = (input: string, forwarded: ConditionalRemoveEntryOptions, recursive: boolean) => mutate(forwarded, value => {
    const name = resolveName(value, input);
    const node = entry(value, name);
    const parent = directory(value, dirname(name));
    if (forwarded.expected?.identityScope !== scope || forwarded.parent.identityScope !== scope
      || ![forwarded.expected.ino, forwarded.parent.ino].every(Number.isSafeInteger)
      || !recursive && !Number.isSafeInteger(forwarded.expected.revision)) throw new FsError('ENOTSUP');
    if (forwarded.expected.ino !== node.ino || forwarded.expected.type !== node.type
      || forwarded.parent.ino !== parent.ino || forwarded.parent.type !== 'directory'
      || !recursive && (forwarded.expected.revision !== node.revision || forwarded.expected.size !== node.bytes.length
        || forwarded.expected.mode !== stat(node).mode || forwarded.expected.mtimeMs !== node.time || forwarded.expected.ctimeMs !== node.time)) throw new FsError('EAGAIN');
    remove(value, name, recursive, recursive ? 'directory' : undefined);
  });
  const observe = async (input: string, forwarded: FsOptions = {}) => {
    const { value } = await read(forwarded);
    return stat(entry(value, resolveName(value, input)));
  };
  interface Retained {
    token: FuseInode; snapshot: NamespaceNode; linked: boolean; references: number; opens: number;
    pending: Set<Promise<unknown>>;
  }
  interface Opened { node: Retained; access: 'read' | 'write' | 'readwrite'; pending: Set<Promise<unknown>> }
  const root = Object.freeze({}) as FuseInode;
  const retained = new Map<FuseInode, Retained>([[root, { token: root,
    snapshot: { ino: 1, revision: 1, type: 'directory', mode: 0o755, time: 0, bytes: [] },
    linked: true, references: 0, opens: 0, pending: new Set() }]]);
  const identities = new Map<number, Retained>([[1, retained.get(root)!]]);
  const handles = new Map<FuseFileHandle, Opened>();
  const directories = new Map<FuseDirectoryHandle, { node: Retained; entries: FuseDirectoryEntry[]; pending: Set<Promise<unknown>> }>();
  const revisions = new WeakMap<FuseRevision, { ino: number; revision: number }>();
  const currentRevisions = new WeakMap<Retained, FuseRevision>();
  const cleanups = new WeakMap<FuseTreeCleanup, { ino: number; active: boolean }>();
  let nextAnonymous = -1;
  const pending = new Set<Promise<unknown>>();
  let closed = false, openings = 0, closings = 0;
  let stagedPages = 0;
  let destruction: Promise<void> | undefined;
  let mutations = Promise.resolve();
  const maxFileBytes = options.maxFileBytes ?? Infinity;
  const admitSize = (size: bigint) => {
    if (size > BigInt(Math.min(maxFileBytes, Number.MAX_SAFE_INTEGER))) throw new FsError('EFBIG');
    if (maxBytes !== Infinity && size > BigInt(maxBytes)) throw new FsError('ENOSPC');
  };
  const check = () => { if (closed) throw new FsError('EBADF'); };
  const inode = (ino: FuseInode): Retained => {
    check(); const node = retained.get(ino);
    if (!node) throw new FsError('EBADF');
    return node;
  };
  const handle = (ino: FuseInode, fh: FuseFileHandle): Opened => {
    const node = inode(ino), held = handles.get(fh);
    if (!held || held.node !== node) throw new FsError('EBADF');
    return held;
  };
  const retire = (node: Retained) => {
    if (node.token !== root && !node.references && !node.opens && !node.pending.size) {
      retained.delete(node.token); identities.delete(node.snapshot.ino);
    }
  };
  const run = <Value>(node: Retained, forwarded: FsOptions, action: () => Promise<Value>, held?: { pending: Set<Promise<unknown>> }, receipt = false,
    cleanup?: (value: Value) => void): Promise<Value> => {
    check(); forwarded.signal?.throwIfAborted();
    const result = Promise.resolve().then(action).then(value => {
      if (!receipt && forwarded.signal?.aborted) { cleanup?.(value); forwarded.signal.throwIfAborted(); }
      return value;
    });
    pending.add(result); node.pending.add(result); held?.pending.add(result);
    const done = () => { pending.delete(result); node.pending.delete(result); held?.pending.delete(result); retire(node); };
    void result.then(done, done);
    return result;
  };
  const component = (value: Uint8Array): string => {
    if (!(value instanceof Uint8Array) || !value.length || value.includes(0) || value.includes(47)) throw new FsError('EINVAL');
    let name: string;
    try { name = new TextDecoder('utf-8', { fatal: true }).decode(value); } catch { throw new FsError('ENOTSUP'); }
    if (name === '.' || name === '..') throw new FsError('EINVAL');
    return name;
  };
  const nativeStat = (node: Retained): FuseStat => {
    const value = node.snapshot;
    let revision = currentRevisions.get(node);
    if (!revision || revisions.get(revision)?.revision !== value.revision) {
      revision = Object.freeze({}) as FuseRevision;
      revisions.set(revision, { ino: value.ino, revision: value.revision }); currentRevisions.set(node, revision);
    }
    const time = BigInt(Math.trunc(value.time)) * 1000000n + BigInt(Math.round(value.time % 1 * 1000000));
    return { type: value.type, size: BigInt(value.bytes.length), identityDomain: scope, permissions: false, mode: (value.type === 'file' ? 0o100000 : 0o040000) | value.mode,
      conditionalRemoval: value.type === 'directory', treeRemoval: value.type === 'directory', treeCleanup: value.type === 'directory', anonymousFiles: value.type === 'directory',
      atomicPublication: true, preserveIdentityPublication: true,
      dev: value.ino < 0 ? 1n : 0n, ino: BigInt(Math.abs(value.ino)), nlink: node.linked ? 1n : 0n, revision, atimeNs: time, mtimeNs: time, ctimeNs: time };
  };
  const retain = (value: NamespaceNode) => {
    let node = identities.get(value.ino);
    if (!node) {
      node = { token: Object.freeze({}) as FuseInode, snapshot: value, linked: true, references: 0, opens: 0, pending: new Set() };
      retained.set(node.token, node); identities.set(value.ino, node);
    }
    node.snapshot = value; node.linked = true; node.references++;
    return { ino: node.token, attr: nativeStat(node) };
  };
  const synchronize = (value: Namespace) => {
    const nodes = new Map(Object.values(value.nodes).map(node => [node.ino, node]));
    for (const held of retained.values()) {
      const current = nodes.get(held.snapshot.ino);
      held.linked = current !== undefined;
      if (current) held.snapshot = current;
    }
  };
  const refresh = async (node: Retained, forwarded: FsOptions) => {
    if (node.snapshot.ino < 0) return node.snapshot;
    const { value } = await read(forwarded);
    synchronize(value);
    return node.snapshot;
  };
  const parentName = (value: Namespace, parent: Retained): string => {
    const found = Object.entries(value.nodes).find(([, node]) => node.ino === parent.snapshot.ino);
    if (!found) throw new FsError('ENOENT');
    if (found[1].type !== 'directory') throw new FsError('ENOTDIR');
    return found[0];
  };
  const childName = (value: Namespace, parent: Retained, name: string): string => {
    const base = parentName(value, parent);
    return (base === '/' ? '' : base) + '/' + name;
  };
  const admitGuards = (forwarded: FuseMutationOptions) => {
    const ancestors = forwarded.ancestors?.map(binding => ({ parent: inode(binding.parent), name: component(binding.name), node: inode(binding.ino) }));
    const entries = forwarded.entries?.map(binding => ({ parent: inode(binding.parent), name: component(binding.name), receipt: binding.expected }));
    return (value: Namespace) => {
        for (const binding of ancestors ?? []) {
          let path: string;
          try { path = childName(value, binding.parent, binding.name); } catch { throw new FsError('EAGAIN'); }
          if (value.nodes[path]?.ino !== binding.node.snapshot.ino) throw new FsError('EAGAIN');
        }
        for (const binding of entries ?? []) {
          const prior = value.nodes[childName(value, binding.parent, binding.name)];
          if (binding.receipt === null) { if (prior) throw new FsError('EAGAIN'); }
          else { if (!prior) throw new FsError('EAGAIN'); expected(binding.receipt, prior); }
        }
    };
  };
  const nativeMutate = <Value>(forwarded: FuseMutationOptions, action: (value: Namespace) => Value): Promise<Value> => {
    const assertGuards = admitGuards(forwarded);
    const result = mutations.then(async () => {
      forwarded.signal?.throwIfAborted();
      const committed = await mutate(forwarded, value => { assertGuards(value); return { value, result: action(value) }; });
      synchronize(committed.value);
      return committed.result;
    });
    mutations = result.then(() => {}, () => {});
    return result;
  };
  const mode = (value: number | undefined, fallback: number): number => {
    if (value === undefined) return fallback;
    if (!Number.isInteger(value) || value < 0 || value > 0o7777) throw new FsError('EINVAL');
    return value;
  };
  const admitOpen = () => {
    if (handles.size + openings + closings >= (options.maxOpenFiles ?? Infinity)) throw new FsError('EMFILE');
    openings++;
  };
  const opened = (node: Retained, access: Opened['access']) => {
    const fh = Object.freeze({}) as FuseFileHandle;
    handles.set(fh, { node, access, pending: new Set() }); node.opens++;
    return fh;
  };
  const expected = (receipt: FuseRevision | undefined, node: NamespaceNode) => {
    if (receipt === undefined) return;
    const previous = revisions.get(receipt);
    if (!previous || previous.ino !== node.ino || previous.revision !== node.revision) throw new FsError('EAGAIN');
  };
  const updateFile = async (held: Opened, forwarded: FsOptions, change: (node: NamespaceNode) => void) => {
    if (held.access === 'read') throw new FsError('EBADF');
    if (held.node.snapshot.ino < 0) {
      forwarded.signal?.throwIfAborted();
      const node = { ...held.node.snapshot, bytes: [...held.node.snapshot.bytes] };
      change(node);
      if (node.bytes.length > maxFileBytes) throw new FsError('EFBIG');
      node.revision++; node.time = Date.now(); held.node.snapshot = node;
      return node;
    }
    const result = await nativeMutate(forwarded, value => {
      const node = Object.values(value.nodes).find(node => node.ino === held.node.snapshot.ino)
        ?? { ...held.node.snapshot, bytes: [...held.node.snapshot.bytes] };
      change(node);
      if (node.bytes.length > maxFileBytes) throw new FsError('EFBIG');
      node.revision++; node.time = Date.now();
      return node;
    });
    held.node.snapshot = result;
    return result;
  };
  const cleanup = (parent: Retained, name: string, ino: number): FuseTreeCleanup => {
    const state = { ino, active: true };
    let completion: Promise<void> | undefined;
    const lease: FuseTreeCleanup = {
      remove(forwarded = {}) {
        if (completion) return completion;
        if (!state.active) return Promise.reject(new FsError('EBADF'));
        state.active = false;
        return completion = nativeMutate(forwarded, value => {
          let path: string;
          try { path = childName(value, parent, name); } catch { throw new FsError('EAGAIN'); }
          if (value.nodes[path]?.ino !== ino) throw new FsError('EAGAIN');
          remove(value, path, true, 'directory');
        });
      },
      close() { state.active = false; return completion ??= Promise.resolve(); },
    };
    cleanups.set(lease, state); return lease;
  };
  const fuse: FuseFileSystem = {
    root,
    destroy() {
      if (destruction) return destruction;
      closed = true;
      return destruction = Promise.resolve().then(async () => {
        await Promise.allSettled([...pending]);
        handles.clear(); directories.clear(); retained.clear(); identities.clear();
      });
    },
    async lookup(parent, bytes, forwarded = {}) {
      const node = inode(parent), name = component(bytes);
      return run(node, forwarded, async () => {
        const { value } = await read(forwarded);
        const found = entry(value, childName(value, node, name));
        forwarded.signal?.throwIfAborted();
        synchronize(value);
        return retain(found);
      }, undefined, false, acquired => { const held = retained.get(acquired.ino)!; held.references--; retire(held); });
    },
    async forget(ino, count) {
      const node = inode(ino);
      if (!Number.isSafeInteger(count) || count < 0 || count > node.references) throw new FsError('EINVAL');
      node.references -= count; retire(node);
    },
    async getpath(ino, forwarded = {}) {
      const node = inode(ino);
      return run(node, forwarded, async () => new BytePath(new TextEncoder().encode(parentName((await read(forwarded)).value, node))));
    },
    async getattr(ino, fh, forwarded = {}) {
      const node = fh === undefined ? inode(ino) : handle(ino, fh).node;
      return run(node, forwarded, async () => { await refresh(node, forwarded); return nativeStat(node); }, fh === undefined ? undefined : handles.get(fh));
    },
    async access(ino, mask, forwarded = {}) {
      const node = inode(ino);
      if (!Number.isInteger(mask) || mask < 0 || mask > 7) throw new FsError('EINVAL');
      await run(node, forwarded, async () => { await refresh(node, forwarded); });
    },
    async open(ino, forwarded = {}) {
      const node = inode(ino), access = forwarded.access ?? 'read';
      if (!['read', 'write', 'readwrite'].includes(access)) throw new FsError('EINVAL');
      admitOpen();
      try { return await run(node, forwarded, async () => {
        const current = await refresh(node, forwarded);
        if (current.type !== 'file') throw new FsError('EISDIR');
        if (current.bytes.length > maxFileBytes) throw new FsError('EFBIG');
        forwarded.signal?.throwIfAborted();
        return opened(node, access);
      }, undefined, false, fh => { handles.delete(fh); node.opens--; retire(node); }); } finally { openings--; }
    },
    async create(parent, bytes, forwarded) {
      forwarded = { ...forwarded };
      if (forwarded.ownCleanup || forwarded.expected !== undefined) throw new FsError('ENOTSUP');
      const node = inode(parent), name = component(bytes), access = forwarded.access ?? 'write';
      const permissions = mode(forwarded.mode, 0o666);
      if (!['w', 'wx', 'a', 'ax'].includes(forwarded.flag) || !['read', 'write', 'readwrite'].includes(access)) throw new FsError('EINVAL');
      admitOpen();
      try { return await run(node, forwarded, async () => {
        const result = await nativeMutate(forwarded, value => {
          const path = childName(value, node, name), prior = value.nodes[path];
          if (prior && (forwarded.flag === 'wx' || forwarded.flag === 'ax')) throw new FsError('EEXIST');
          if (prior && prior.type !== 'file') throw new FsError('EISDIR');
          if (prior && forwarded.flag === 'a' && prior.bytes.length > maxFileBytes) throw new FsError('EFBIG');
          const creation = !prior ? 'created' as const : forwarded.flag === 'w' ? 'truncated' as const : 'opened' as const;
          const current = creation === 'opened' ? prior! : write(value, path, new Uint8Array(), false, permissions);
          return { current, creation };
        });
        const acquired = retain(result.current);
        return { ...acquired, fh: opened(retained.get(acquired.ino)!, access), creation: result.creation };
      }, undefined, true); } finally { openings--; }
    },
    async createAnonymous(parent, permissions, forwarded = {}) {
      const directory = inode(parent), selected = mode(permissions, 0o600);
      admitOpen();
      try { return await run(directory, forwarded, async () => {
        parentName((await read(forwarded)).value, directory);
        forwarded.signal?.throwIfAborted();
        const entry = retain({ ino: nextAnonymous--, revision: 1, type: 'file', mode: selected, time: Date.now(), bytes: [] });
        const node = retained.get(entry.ino)!; node.linked = false;
        return { ...entry, attr: nativeStat(node), fh: opened(node, 'readwrite'), creation: 'created' as const };
      }, undefined, true); } finally { openings--; }
    },
    async fileInfo(ino, fh, forwarded = {}) {
      const held = handle(ino, fh);
      return run(held.node, forwarded, async () => ({ seekable: true, appendPosition: true }), held);
    },
    async probeRead(ino, fh, forwarded = {}) {
      const held = handle(ino, fh);
      return run(held.node, forwarded, async () => 'ready' as const, held);
    },
    async seekEnd(ino, fh, forwarded = {}) {
      const held = handle(ino, fh);
      return run(held.node, forwarded, async () => BigInt((await refresh(held.node, forwarded)).bytes.length), held);
    },
    async read(ino, fh, offset, size, forwarded = {}) {
      const held = handle(ino, fh);
      if (held.access === 'write') throw new FsError('EBADF');
      if (typeof offset !== 'bigint' || !Number.isSafeInteger(size) || size < 0) throw new FsError('EINVAL');
      fileOffset(offset);
      return run(held.node, forwarded, async () => {
        const current = await refresh(held.node, forwarded);
        if (current.bytes.length > maxFileBytes) throw new FsError('EFBIG');
        if (offset >= BigInt(current.bytes.length) || !size) return new Uint8Array();
        const start = Number(offset);
        return Uint8Array.from(current.bytes.slice(start, start + Math.min(size, chunkBytes)));
      }, held);
    },
    async write(ino, fh, offset, input, forwarded = {}) {
      const held = handle(ino, fh);
      if (typeof offset !== 'bigint' || !(input instanceof Uint8Array)) throw new FsError('EINVAL');
      fileOffset(offset);
      if (held.access === 'read') throw new FsError('EBADF');
      if (!input.length) return run(held.node, forwarded, async () => 0, held);
      admitSize(offset + BigInt(input.length));
      const bytes = new Uint8Array(input);
      return run(held.node, forwarded, async () => {
        await updateFile(held, forwarded, current => {
          const start = Number(offset), size = Math.max(current.bytes.length, start + bytes.length);
          while (current.bytes.length < size) current.bytes.push(0);
          for (let index = 0; index < bytes.length; index++) current.bytes[start + index] = bytes[index]!;
        });
        return bytes.length;
      }, held, true);
    },
    async append(ino, fh, input, forwarded = {}) {
      const held = handle(ino, fh);
      if (!(input instanceof Uint8Array)) throw new FsError('EINVAL');
      const bytes = new Uint8Array(input);
      return run(held.node, forwarded, async () => {
        const current = await updateFile(held, forwarded, node => {
          admitSize(BigInt(node.bytes.length) + BigInt(bytes.length));
          for (const byte of bytes) node.bytes.push(byte);
        });
        return { count: bytes.length, position: BigInt(current.bytes.length) };
      }, held, true);
    },
    async setattr(ino, changes, fh, forwarded = {}) {
      const node = inode(ino);
      const held = fh === undefined ? { node, access: 'readwrite' as const, pending: new Set<Promise<unknown>>() } : handle(ino, fh);
      if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new FsError('EINVAL');
      if (Object.keys(changes).some(key => key !== 'size')) throw new FsError('ENOTSUP');
      const size = changes.size;
      if (size !== undefined && typeof size !== 'bigint') throw new FsError('EINVAL');
      if (size !== undefined) fileOffset(size);
      if (size !== undefined) admitSize(size);
      if (node.snapshot.type !== 'file' && size !== undefined) throw new FsError('EISDIR');
      return run(node, forwarded, async () => {
        if (size !== undefined) await updateFile(held, forwarded, current => {
          current.bytes.length = Math.min(current.bytes.length, Number(size));
          while (current.bytes.length < Number(size)) current.bytes.push(0);
        });
        return nativeStat(node);
      }, fh === undefined ? undefined : held, true);
    },
    async flush(ino, fh, forwarded = {}) { const held = handle(ino, fh); await run(held.node, forwarded, async () => {}, held); },
    async fsync(ino, fh, _dataOnly, forwarded = {}) { const held = handle(ino, fh); await run(held.node, forwarded, async () => {}, held); },
    async release(ino, fh) {
      const held = handle(ino, fh); handles.delete(fh);
      closings++;
      try {
        await run(held.node, {}, async () => { await Promise.allSettled([...held.pending]); held.node.opens--; });
      } finally { closings--; retire(held.node); }
    },
    async readlink(ino, forwarded = {}) { inode(ino); forwarded.signal?.throwIfAborted(); throw new FsError('EINVAL'); },
    async mkdir(parent, bytes, permissions, forwarded = {}) {
      forwarded = { ...forwarded };
      if (forwarded.restoreMode !== undefined) throw new FsError('ENOTSUP');
      const node = inode(parent), name = component(bytes), selected = mode(permissions, 0o777);
      return run(node, forwarded, async () => {
        const created = await nativeMutate(forwarded, value => {
        const path = childName(value, node, name), prior = value.nodes[path];
        if (forwarded.expected !== undefined) {
          if (forwarded.expected === null) { if (prior) throw new FsError('EAGAIN'); }
          else { if (!prior) throw new FsError('EAGAIN'); expected(forwarded.expected, prior); }
        }
        return create(value, path, 'directory', selected);
      });
        return { ...retain(created), ...(forwarded.ownCleanup ? { cleanup: cleanup(node, name, created.ino) } : {}) };
      }, undefined, true);
    },
    async prepareTreeCleanup(parent, bytes, ino, forwarded = {}) {
      const node = inode(parent), target = inode(ino), name = component(bytes);
      return run(node, forwarded, async () => {
        const { value } = await read(forwarded);
        if (entry(value, childName(value, node, name)).ino !== target.snapshot.ino) throw new FsError('EAGAIN');
        if (target.snapshot.type !== 'directory') throw new FsError('ENOTDIR');
        return cleanup(node, name, target.snapshot.ino);
      }, undefined, false, lease => lease.close());
    },
    async checkTreeCleanup(lease, ino, forwarded = {}) {
      const node = inode(ino), state = cleanups.get(lease);
      await run(node, forwarded, async () => { if (!state?.active || state.ino !== node.snapshot.ino) throw new FsError('EAGAIN'); });
    },
    async checkEntries(forwarded) {
      const node = inode(root), assertGuards = admitGuards(forwarded);
      await run(node, forwarded, async () => { assertGuards((await read(forwarded)).value); });
    },
    async unlink(parent, bytes, forwarded = {}) {
      forwarded = { ...forwarded };
      if (forwarded.returnReceipt) throw new FsError('ENOTSUP');
      const node = inode(parent), name = component(bytes);
      await run(node, forwarded, () => nativeMutate(forwarded, value => {
        const path = childName(value, node, name); expected(forwarded.expected, entry(value, path)); remove(value, path, false, 'file');
      }), undefined, true);
    },
    async rmdir(parent, bytes, forwarded = {}) {
      forwarded = { ...forwarded };
      if (forwarded.returnReceipt) throw new FsError('ENOTSUP');
      const node = inode(parent), name = component(bytes);
      await run(node, forwarded, () => nativeMutate(forwarded, value => {
        const path = childName(value, node, name); expected(forwarded.expected, entry(value, path)); remove(value, path, false, 'directory');
      }), undefined, true);
    },
    async removeTree(parent, bytes, forwarded) {
      forwarded = { ...forwarded };
      const node = inode(parent), name = component(bytes);
      await run(node, forwarded, () => nativeMutate(forwarded, value => {
        const path = childName(value, node, name); expected(forwarded.expected, entry(value, path)); remove(value, path, true, 'directory');
      }), undefined, true);
    },
    async rename(parent, bytes, destination, target, forwarded = {}) {
      forwarded = { ...forwarded };
      const node = inode(parent), other = inode(destination), name = component(bytes), newName = component(target);
      await run(node, forwarded, () => run(other, forwarded, () => nativeMutate(forwarded, value => {
        const from = childName(value, node, name), to = childName(value, other, newName), current = entry(value, from);
        if (from === to) return;
        if (to.startsWith(from + '/')) throw new FsError('EINVAL');
        if (value.nodes[to]) { if (forwarded.noReplace) throw new FsError('EEXIST'); remove(value, to, false, current.type); }
        for (const path of Object.keys(value.nodes).filter(path => path === from || path.startsWith(from + '/'))) {
          value.nodes[to + path.slice(from.length)] = value.nodes[path]!; delete value.nodes[path];
        }
      }), undefined, true), undefined, true);
    },
    async publish(parent, bytes, source, forwarded) {
      forwarded = { ...forwarded };
      if (forwarded.backup || forwarded.atimeNs !== undefined || forwarded.mtimeNs !== undefined || forwarded.ownCleanup) throw new FsError('ENOTSUP');
      const removals = forwarded.remove?.map(binding => ({ parent: inode(binding.parent), name: component(binding.name), receipt: binding.expected }));
      const node = inode(parent), name = component(bytes), permissions = mode(forwarded.mode, 0o666);
      if (forwarded.expected !== null && !revisions.has(forwarded.expected)) throw new FsError('EAGAIN');
      return run(node, forwarded, async () => {
        let pages = 0, length = 0;
        try {
          const data = await collectBytes((async function* () {
            for await (const chunk of readBytes(source, forwarded.signal)) {
              length += chunk.length;
              admitSize(BigInt(length));
              const required = Math.ceil(length / chunkBytes);
              const total = stagedPages + required - pages;
              if (total > (options.maxStagedPages ?? Infinity) || total * chunkBytes > (options.maxStagedBytes ?? Infinity)) throw new FsError('ENOSPC');
              stagedPages = total; pages = required;
              yield chunk;
            }
          })(), { ...forwarded, maxBytes: Math.min(maxFileBytes, forwarded.maxBytes ?? Infinity) });
          return retain(await nativeMutate(forwarded, value => {
            const path = childName(value, node, name), prior = value.nodes[path];
            if (forwarded.expected === null) { if (prior) throw new FsError('EAGAIN'); }
            else { if (!prior) throw new FsError('EAGAIN'); expected(forwarded.expected, prior); }
            for (const removal of removals ?? []) {
              const target = childName(value, removal.parent, removal.name), current = value.nodes[target];
              if (target === path) throw new FsError('EINVAL');
              if (removal.receipt === null) { if (current) throw new FsError('EAGAIN'); }
              else { if (!current) throw new FsError('EAGAIN'); expected(removal.receipt, current); remove(value, target, false, 'file'); }
            }
            if (prior) { if (prior.type !== 'file') throw new FsError('EISDIR'); if (!forwarded.preserveIdentity) delete value.nodes[path]; }
            else if (forwarded.preserveIdentity) throw new FsError('EINVAL');
            return write(value, path, data, !forwarded.preserveIdentity, permissions);
          }));
        } finally { stagedPages -= pages; }
      }, undefined, true);
    },
    async opendir(ino, forwarded = {}) {
      const node = inode(ino);
      return run(node, forwarded, async () => {
        const { value } = await read(forwarded), name = parentName(value, node);
        const entries = Object.entries(value.nodes).filter(([path]) => path !== '/' && dirname(path) === name)
          .map(([path, entry], index) => ({ name: new TextEncoder().encode(path.slice(path.lastIndexOf('/') + 1)), type: entry.type, nextOffset: BigInt(index + 1) }));
        forwarded.signal?.throwIfAborted();
        const dh = Object.freeze({}) as FuseDirectoryHandle;
        directories.set(dh, { node, entries, pending: new Set() }); node.opens++;
        return dh;
      }, undefined, false, dh => { directories.delete(dh); node.opens--; retire(node); });
    },
    async readdir(ino, dh, offset, maximum, forwarded = {}) {
      const node = inode(ino), held = directories.get(dh);
      if (!held || held.node !== node) throw new FsError('EBADF');
      if (typeof offset !== 'bigint' || offset < 0n || offset > 0xffffffffffffffffn || !Number.isSafeInteger(maximum) || maximum < 0) throw new FsError('EINVAL');
      if (offset > BigInt(held.entries.length)) throw new FsError('EINVAL');
      return run(node, forwarded, async () => ({ entries: maximum ? held.entries.slice(Number(offset), Number(offset) + maximum)
        .map(entry => ({ ...entry, name: new Uint8Array(entry.name) })) : [], eof: maximum > 0 && offset + BigInt(maximum) >= BigInt(held.entries.length) }), held);
    },
    async releasedir(ino, dh) {
      const node = inode(ino), held = directories.get(dh);
      if (!held || held.node !== node) throw new FsError('EBADF');
      directories.delete(dh);
      await run(node, {}, async () => { await Promise.allSettled([...held.pending]); node.opens--; });
      retire(node);
    },
  };
  const filesystem: FileSystem = {
    capabilities: Object.freeze({ read: true, write: true, append: true, stat: true, readdir: true, realpath: true, access: true,
      mkdir: true, recursiveMkdir: true, explicitDirectories: true, implicitDirectories: false, exclusiveCreate: true,
      remove: true, removeDirectory: true, recursiveRemove: true, atomicTreeRemoval: true, atomicEntryRemoval: true, atomicEntryRemovalReceipt: false,
      rename: true, atomicRename: true, atomicRenameNoReplace: true, copy: true, exclusiveCopy: true,
      readOnly: false, symlinks: false, hardlinks: false, permissions: false, timestamps: false }),
    stat: observe,
    lstat: observe,
    async readFile(input, forwarded = {}) {
      const { value } = await read(forwarded);
      const node = entry(value, resolveName(value, input));
      if (node.type !== 'file') throw new FsError('EISDIR');
      if (forwarded.maxBytes !== undefined && node.bytes.length > forwarded.maxBytes) throw new FsError('EFBIG');
      return Uint8Array.from(node.bytes);
    },
    async writeFile(input, data, forwarded = {}) {
      if (!(data instanceof Uint8Array)) throw new FsError('EINVAL');
      if (data.length > maxBytes) throw new FsError('ENOSPC');
      const flag = forwarded.flag ?? 'w';
      if (!['w', 'wx', 'a', 'ax'].includes(flag)) throw new FsError('EINVAL');
      const owned = Uint8Array.from(data);
      await mutate(forwarded, value => write(value, resolveName(value, input, true), owned, flag === 'wx' || flag === 'ax', forwarded.mode, flag === 'a' || flag === 'ax'));
    },
    async appendFile(input, data, forwarded = {}) {
      if (!(data instanceof Uint8Array)) throw new FsError('EINVAL');
      if (data.length > maxBytes) throw new FsError('ENOSPC');
      const owned = Uint8Array.from(data);
      await mutate(forwarded, value => write(value, resolveName(value, input, true), owned, false, forwarded.mode, true));
    },
    async readdir(input, forwarded = {}) {
      const { value } = await read(forwarded);
      const name = resolveName(value, input);
      directory(value, name);
      const entries = Object.entries(value.nodes).filter(([candidate]) => candidate !== '/' && dirname(candidate) === name);
      if (forwarded.maxEntries !== undefined && entries.length > forwarded.maxEntries) throw new FsError('EFBIG');
      return entries.map(([candidate, node]) => ({ name: candidate.slice(candidate.lastIndexOf('/') + 1), type: node.type }));
    },
    async mkdir(input, forwarded = {}) {
      await mutate(forwarded, value => {
        const name = resolveName(value, input, true, true, forwarded.recursive ? forwarded.mode ?? 0o755 : undefined);
        if (forwarded.recursive && value.nodes[name]) directory(value, name);
        else create(value, name, 'directory', forwarded.mode ?? 0o755);
      });
    },
    async rm(input, forwarded = {}) {
      entryPath(input);
      await mutate(forwarded, value => {
        const name = resolveName(value, input, forwarded.force === true, true);
        if (!value.nodes[name] && forwarded.force) return;
        remove(value, name, forwarded.recursive === true);
      });
    },
    async unlink(input, forwarded = {}) { entryPath(input); await mutate(forwarded, value => remove(value, resolveName(value, input), false, 'file')); },
    async rmdir(input, forwarded = {}) { entryPath(input); await mutate(forwarded, value => remove(value, resolveName(value, input), false, 'directory')); },
    async removeTreeConditional(input, forwarded) { entryPath(input); return conditionalRemove(input, forwarded, true); },
    async removeEntryConditional(input, forwarded) {
      forwarded.signal?.throwIfAborted();
      if (forwarded.returnRemainingStat === true) throw new FsError('ENOTSUP');
      entryPath(input);
      return conditionalRemove(input, forwarded, false);
    },
    async rename(source, destination, forwarded = {}) {
      entryPath(source); entryPath(destination);
      await mutate(forwarded, value => {
        const from = resolveName(value, source);
        const node = entry(value, from);
        const to = resolveName(value, destination, true, node.type === 'directory');
        if (from === to) return;
        if (from === '/' || to === '/') throw new FsError('EBUSY');
        if (to.startsWith(from + '/')) throw new FsError('EINVAL');
        directory(value, dirname(to));
        if (value.nodes[to]) {
          if (forwarded.noReplace) throw new FsError('EEXIST');
          remove(value, to, false, node.type);
        }
        for (const name of Object.keys(value.nodes).filter(name => name === from || name.startsWith(from + '/'))) {
          value.nodes[to + name.slice(from.length)] = value.nodes[name]!;
          delete value.nodes[name];
        }
      });
    },
    async copyFile(source, destination, forwarded = {}) {
      await mutate(forwarded, value => {
        const from = resolveName(value, source), to = resolveName(value, destination, true);
        const node = entry(value, from);
        if (node.type !== 'file') throw new FsError('EISDIR');
        if (from === to) throw new FsError('EINVAL');
        write(value, to, Uint8Array.from(node.bytes), forwarded.exclusive, node.mode);
      });
    },
    async realpath(input, forwarded = {}) { return resolveName((await read(forwarded)).value, input); },
    async access(input, mode = 0, forwarded = {}) {
      if (!Number.isInteger(mode) || mode < 0 || mode > 7) throw new FsError('EINVAL');
      resolveName((await read(forwarded)).value, input);
    },
  };
  const version = (node: NamespaceNode): ObjectFileVersion => {
    const bytes = Uint8Array.from(node.bytes);
    let closed = false;
    return { revision: node.ino + ':' + node.revision, stat: stat(node),
      async read(position, maxLength, forwarded = {}) {
        forwarded.signal?.throwIfAborted();
        if (closed) throw new FsError('EBADF');
        return bytes.slice(position, position + maxLength);
      },
      async close() { closed = true; },
    };
  };
  const descriptors = withObjectFileDescriptors(filesystem, {
    async acquire(input, forwarded) {
      const { value } = await read(forwarded);
      const node = value.nodes[resolveName(value, input, true)];
      if (!node) return undefined;
      if (node.type !== 'file') throw new FsError('EISDIR');
      return version(node);
    },
    async publish(input, expectedRevision, source, forwarded) {
      const bytes = await collectBytes(source, { ...forwarded, ...(maxBytes === Infinity ? {} : { maxBytes: maxBytes }) });
      if (bytes.length !== forwarded.size) throw new FsError('EIO');
      const published = await mutate(forwarded, value => {
        const name = resolveName(value, input, true), node = value.nodes[name];
        if (expectedRevision === null ? node !== undefined : !node || node.ino + ':' + node.revision !== expectedRevision) throw new FsError('EAGAIN');
        return write(value, name, bytes, false, forwarded.mode);
      });
      return version(published);
    },
  }, descriptorOptions);
  registerFuseIdentity(fuse, ino => ({ domain: fuse, node: inode(ino) }));
  return Object.assign(Object.create(descriptors) as FileSystem, { fuse });
}
