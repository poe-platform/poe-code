import { registerFuseIdentity } from "../fuse-identity.js";
import { fuseCommitGuard } from "../fuse-atomic.js";
import { FsError } from '../../contracts/errors.js';
import { abortable, composeAbortSignals } from '../../contracts/abort.js';
import type { FsOptions } from '../../contracts/filesystem.js';
import type { FuseFileSystem, FuseInode, FuseFileHandle, FuseDirectoryHandle, FuseRevision, FuseStat, FuseDirectoryEntry, FuseMutationOptions, FuseRemovalContext } from '../../contracts/fuse.js';
import { BytePath, fileOffset } from '../../contracts/object.js';
import { collectBytes, readBytes, toByteSource, type ByteSource } from '../../contracts/io.js';
import { chargeScopedTransportCall } from '#safe-fs-platform';
import { enableS3TransportBudget } from '../../platform/transport-budget.js';
import { compareKeys } from "./key-order.js";
import { S3RenameError } from './rename-error.js';
import { ownedS3HeadIdentity, queryS3Head } from './head-identity.js';
import { encodeCopySource, type S3HeadOutput, type S3ObjectSummary, type S3Transport } from './transport.js';

export interface S3FuseOptions {
  readonly transport: S3Transport;
  readonly bucket: string;
  readonly prefix?: string;
  readonly readOnly?: boolean;
  readonly allowNonAtomicRename?: boolean;
  readonly pageSize?: number;
  readonly maxReadBytes?: number;
  readonly maxStreamBytes?: number;
  readonly maxListEntries?: number;
  readonly maxRequests?: number;
  readonly removalLimits?: {
    readonly maxRequests?: number;
    readonly maxListEntries?: number;
    readonly maxDeleteObjects?: number;
  };
}

interface Node {
  token: FuseInode; key: string; type: 'file' | 'directory'; metadata: S3HeadOutput;
  implicit: boolean;
  linked: boolean; references: number; opens: number; pending: Set<Promise<unknown>>;
}
interface Handle {
  node: Node; access: 'read' | 'write' | 'readwrite'; metadata: S3HeadOutput; data?: Uint8Array;
  iterator?: AsyncIterator<Uint8Array>; remainder?: Uint8Array; position: bigint; eof: boolean; dirty: boolean;
  range?: { start: bigint; end: bigint };
  closeRead?: (reason?: unknown) => void;
  pending: Set<Promise<unknown>>; queue: Promise<void>;
  failure?: { error: unknown };
}
interface DirectoryHandle {
  node: Node; entries: FuseDirectoryEntry[]; base: bigint; issued: bigint;
  token?: string; started: boolean; eof: boolean; pages: number; count: number;
  tokens: Set<string>; pending: Set<Promise<unknown>>; queue: Promise<void>;
  seen: Map<string, Node['type']>;
}

/** S3 keys and validators are native transport authority. No operation calls
 * the pathname FileSystem facade. Read handles own the acquired response body;
 * writable handles publish their bounded private image conditionally on flush. */
export function createS3FuseFileSystem(options: S3FuseOptions): FuseFileSystem {
  const unguarded = (controls: FuseMutationOptions) => {
    if (controls.ancestors?.length || controls.entries?.length || Reflect.get(controls, fuseCommitGuard)) throw new FsError('ENOTSUP');
  };
  enableS3TransportBudget();
  options = { ...options };
  if (options.removalLimits !== undefined) options = { ...options, removalLimits: { ...options.removalLimits } };
  if (!options.transport || ['headObject', 'getObject', 'putObject', 'deleteObject', 'copyObject', 'listObjectsV2']
    .some(method => typeof Reflect.get(options.transport, method) !== 'function')) {
    throw new FsError('EINVAL', { message: 'an explicit six-operation S3 transport is required' });
  }
  if (typeof options.bucket !== 'string' || !options.bucket || [...options.bucket].some(char => '/:\0'.includes(char))) {
    throw new FsError('EINVAL', { message: 'bucket must be a nonempty bucket name, not a URL or ARN' });
  }
  const inputPrefix = options.prefix ?? '';
  if (typeof inputPrefix !== 'string') throw new FsError('EINVAL');
  const prefixParts = inputPrefix.endsWith('/') ? inputPrefix.slice(0, -1).split('/') : inputPrefix.split('/');
  if (inputPrefix.includes('\0')
    || new TextDecoder().decode(new TextEncoder().encode(inputPrefix)) !== inputPrefix
    || inputPrefix !== '' && prefixParts.some(part => !part || part === '.' || part === '..')) {
    throw new FsError('EINVAL', { message: 'prefix must be a canonical relative object-key prefix' });
  }
  const limit = (value: number, name: string, minimum: number, maximum = Infinity) => {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < minimum) || value > maximum) {
      throw new FsError('EINVAL', { message: `invalid ${name}` });
    }
    return value;
  };
  limit(options.pageSize ?? 1000, 'pageSize', 1, 1000);
  for (const name of ['maxReadBytes', 'maxStreamBytes'] as const) limit(options[name] ?? Infinity, name, 0);
  for (const name of ['maxRequests', 'maxListEntries'] as const) limit(options[name] ?? Infinity, name, 1);
  for (const name of ['maxRequests', 'maxListEntries', 'maxDeleteObjects'] as const) limit(options.removalLimits?.[name] ?? Infinity, `removalLimits.${name}`, 1);
  const client = options.transport, bucket = options.bucket;
  const prefix = !options.prefix ? '' : options.prefix.endsWith('/') ? options.prefix : options.prefix + '/';
  if (new TextEncoder().encode(prefix).length > 1024) throw new FsError('ENAMETOOLONG');
  let requests = 0;
  const removalBudgets = new WeakMap<FuseRemovalContext, { requests: number; entries: number; deleted: number }>();
  const removalBudget = (controls: FsOptions) => {
    if (!controls.removal) return undefined;
    if (!controls.removal.active) throw new FsError('EBADF');
    let budget = removalBudgets.get(controls.removal);
    if (!budget) { budget = { requests: 0, entries: 0, deleted: 0 }; removalBudgets.set(controls.removal, budget); }
    return budget;
  };
  const domain = Object.freeze({});
  const root = Object.freeze({}) as FuseInode;
  const nodes = new Map<FuseInode, Node>();
  const keys = new Map<string, Node>();
  const handles = new Map<FuseFileHandle, Handle>();
  const directories = new Map<FuseDirectoryHandle, DirectoryHandle>();
  const revisions = new WeakMap<FuseRevision, { key: string; etag: string }>();
  const metadataRevisions = new WeakMap<Node, Map<string, FuseRevision>>();
  const pending = new Set<Promise<unknown>>();
  const maximum = Math.min(options.maxStreamBytes ?? Infinity, 5_000_000_000);
  let closed = false;
  let destruction: Promise<void> | undefined;
  const rootNode: Node = { token: root, key: prefix, type: 'directory', metadata: {}, implicit: false, linked: true, references: 0, opens: 0, pending: new Set() };
  nodes.set(root, rootNode); keys.set(prefix, rootNode);
  const check = () => { if (closed) throw new FsError('EBADF'); };
  const inode = (ino: FuseInode): Node => { check(); const node = nodes.get(ino); if (!node) throw new FsError('EBADF'); return node; };
  const file = (ino: FuseInode, fh: FuseFileHandle): Handle => {
    const node = inode(ino), held = handles.get(fh);
    if (!held || held.node !== node) throw new FsError('EBADF');
    return held;
  };
  const retire = (node: Node) => {
    if (node !== rootNode && !node.references && !node.opens && !node.pending.size) {
      nodes.delete(node.token); if (keys.get(node.key) === node) keys.delete(node.key);
    }
  };
  const run = <Value>(node: Node, controls: FsOptions, operation: () => Promise<Value>, held?: { pending: Set<Promise<unknown>> }, receipt = false, cleanup?: (value: Value) => void | Promise<void>): Promise<Value> => {
    check(); controls.signal?.throwIfAborted();
    if ((controls as FuseMutationOptions).entries?.length) throw new FsError('ENOTSUP');
    const result = Promise.resolve().then(operation).then(async value => {
      if (!receipt && controls.signal?.aborted) { await cleanup?.(value); controls.signal.throwIfAborted(); }
      return value;
    });
    pending.add(result); node.pending.add(result); held?.pending.add(result);
    const done = () => { pending.delete(result); node.pending.delete(result); held?.pending.delete(result); retire(node); };
    void result.then(done, done);
    return result;
  };
  const request = async <Value>(controls: FsOptions, operation: () => Promise<Value>): Promise<Value> => {
    controls.signal?.throwIfAborted();
    const removal = removalBudget(controls);
    if (removal && removal.requests >= (options.removalLimits?.maxRequests ?? Infinity)) throw new FsError('EFBIG', { message: 'S3 removal request budget exceeded' });
    if (requests >= (options.maxRequests ?? Infinity)) throw new FsError('EFBIG', { message: 'S3 transport request budget exceeded' });
    chargeScopedTransportCall(controls);
    controls.signal?.throwIfAborted();
    requests++;
    if (removal) removal.requests++;
    try { return await operation(); }
    catch (error) {
      if (controls.signal?.aborted) throw controls.signal.reason;
      if (error instanceof FsError) throw error;
      const record = error as { name?: string; code?: string; $metadata?: { httpStatusCode?: number } };
      const status = record?.$metadata?.httpStatusCode, name = record?.code ?? record?.name;
      const code = status === 404 || name === 'NoSuchKey' || name === 'NotFound' ? 'ENOENT'
        : status === 401 || status === 403 || name === 'AccessDenied' ? 'EACCES'
        : status === 409 || status === 412 || status === 429 || name === 'PreconditionFailed' || name === 'SlowDown' ? 'EAGAIN'
        : status === 408 || name === 'RequestTimeout' || name === 'ETIMEDOUT' ? 'ETIMEDOUT'
        : name === 'MetadataTooLarge' || name === 'InvalidArgument' ? 'EINVAL'
        : status === 501 || name === 'NotImplemented' ? 'ENOTSUP' : 'EIO';
      throw new FsError(code, { cause: error });
    }
  };
  const transportOptions = (controls: FsOptions) => controls.signal ? { abortSignal: controls.signal } : {};
  const writable = () => { if (options.readOnly) throw new FsError('EROFS'); };
  const name = (bytes: Uint8Array) => {
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.includes(0) || bytes.includes(47)) throw new FsError('EINVAL');
    let value: string;
    try { value = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new FsError('ENOTSUP'); }
    if (value === '.' || value === '..') throw new FsError('EINVAL');
    if (bytes.length > 255) throw new FsError('ENAMETOOLONG');
    return value;
  };
  const childKey = (parent: Node, component: string) => {
    if (parent.type !== 'directory') throw new FsError('ENOTDIR');
    if (!parent.linked) throw new FsError('ENOENT');
    const key = parent.key + component;
    if (new TextEncoder().encode(key).length > 1024) throw new FsError('ENAMETOOLONG');
    return key;
  };
  const head = async (key: string, controls: FsOptions) => {
    try { return await request(controls, () => abortable(queryS3Head({ Bucket: bucket, Key: key }, input => client.headObject(input, transportOptions(controls))), controls.signal)); }
    catch (error) { controls.signal?.throwIfAborted(); if (error instanceof FsError && error.code === 'ENOENT') return undefined; throw error; }
  };
  const listing = async (key: string, controls: FsOptions, delimiter?: string, inspection?: 'first' | 'empty') => {
    const contents: S3ObjectSummary[] = [], prefixes: string[] = [], seen = new Set<string>();
    let token: string | undefined, pages = 0;
    do {
      const removal = removalBudget(controls);
      const pageSize = Math.min(inspection === 'first' ? 1 : inspection === 'empty' ? 2 : options.pageSize ?? 1000,
        removal ? (options.removalLimits?.maxListEntries ?? Infinity) - removal.entries + 1 : Infinity);
      const page = await request(controls, () => abortable(client.listObjectsV2({ Bucket: bucket, Prefix: key,
        MaxKeys: pageSize, ...(delimiter ? { Delimiter: delimiter } : {}), ...(token ? { ContinuationToken: token } : {}) }, transportOptions(controls)), controls.signal));
      const count = (page.Contents?.length ?? 0) + (page.CommonPrefixes?.length ?? 0);
      if (count > pageSize) throw new FsError('EIO');
      if (removal) {
        removal.entries += count;
        if (removal.entries > (options.removalLimits?.maxListEntries ?? Infinity)) throw new FsError('EFBIG', { message: 'S3 removal listing budget exceeded' });
      }
      for (const item of page.Contents ?? []) {
        if (typeof item.Key !== 'string' || !item.Key.startsWith(key) || item.Key.includes('\0')) throw new FsError('EIO');
        contents.push(item);
      }
      for (const item of page.CommonPrefixes ?? []) {
        if (!delimiter || typeof item.Prefix !== 'string' || !item.Prefix.startsWith(key) || !item.Prefix.endsWith('/') || item.Prefix === key) throw new FsError('EIO');
        prefixes.push(item.Prefix);
      }
      if (++pages > (options.maxListEntries ?? Infinity) || contents.length + prefixes.length > (options.maxListEntries ?? Infinity)) throw new FsError('EFBIG');
      if (inspection !== 'first' && typeof page.IsTruncated !== 'boolean') throw new FsError('EIO');
      if (inspection === 'first' && contents.length + prefixes.length > 0 || !page.IsTruncated
        || inspection === 'empty' && (contents.some(item => item.Key !== key) || prefixes.length)) break;
      token = page.NextContinuationToken;
      if (!token || seen.has(token)) throw new FsError('EIO');
      seen.add(token);
    } while (token);
    return { contents, prefixes };
  };
  const lookup = async (key: string, controls: FsOptions): Promise<{ key: string; type: Node['type']; metadata: S3HeadOutput; implicit?: boolean }> => {
    const file = await head(key, controls);
    const directory = key + '/';
    if (new TextEncoder().encode(directory).length > 1024) {
      if (file) return { key, type: 'file', metadata: file };
      throw new FsError('ENOENT');
    }
    if (file) {
      const children = await listing(directory, controls, '/', 'first');
      if (children.contents.length || children.prefixes.length) throw new FsError('ENOTSUP', { message: 'S3 file/prefix collision' });
      return { key, type: 'file', metadata: file };
    }
    const marker = await head(directory, controls);
    if (marker) {
      if (marker.ContentLength !== 0) throw new FsError('ENOTSUP');
      return { key: directory, type: 'directory', metadata: marker };
    }
    const children = await listing(directory, controls, '/', 'first');
    if (children.contents.length || children.prefixes.length) return { key: directory, type: 'directory', metadata: {}, implicit: true };
    throw new FsError('ENOENT');
  };
  const stat = (node: Node, metadata = node.metadata, privateChanges = false): FuseStat => {
    const size = node.type === 'directory' ? 0 : metadata.ContentLength;
    if (!Number.isSafeInteger(size) || size! < 0) throw new FsError('EIO');
    const permissions = Number(metadata.Metadata?.['virtual-bash-mode'] ?? (node.type === 'directory' ? 0o755 : 0o644));
    if (!Number.isInteger(permissions) || permissions < 0 || permissions > 0o7777) throw new FsError('EIO');
    const timestamp = (value: number) => {
      if (!Number.isFinite(value)) throw new FsError('EIO');
      return BigInt(Math.trunc(value)) * 1000000n + BigInt(Math.round(value % 1 * 1000000));
    };
    let revision: FuseRevision | undefined;
    if (metadata.ETag && !privateChanges) {
      let retained = metadataRevisions.get(node);
      if (!retained) { retained = new Map(); metadataRevisions.set(node, retained); }
      const live = new Set([node.metadata.ETag, metadata.ETag]);
      for (const held of handles.values()) if (held.node === node) live.add(held.metadata.ETag);
      for (const etag of retained.keys()) if (!live.has(etag)) retained.delete(etag);
      revision = retained.get(metadata.ETag);
      if (!revision || revisions.get(revision)?.key !== node.key) {
        revision = Object.freeze({}) as FuseRevision; revisions.set(revision, { key: node.key, etag: metadata.ETag }); retained.set(metadata.ETag, revision);
      }
    }
    const modified = metadata.LastModified?.getTime() ?? 0;
    return { type: node.type, size: BigInt(size!), identityDomain: domain, dev: 0n, permissions: false,
      ...(node.implicit ? { implicitDirectory: true } : {}),
      snapshotRmdir: node.type === 'directory' && !options.readOnly,
      conditionalRemoval: node === rootNode && !options.readOnly && client.capabilities?.conditionalDelete === true,
      treeRemoval: false, recursiveRemoval: node.type === 'directory' && !options.readOnly, treeCleanup: false, anonymousFiles: false,
      atomicPublication: client.capabilities?.conditionalPut === true, preserveIdentityPublication: false,
      mode: (node.type === 'directory' ? 0o040000 : 0o100000) | permissions, nlink: node.linked ? 1n : 0n,
      atimeNs: timestamp(Number(metadata.Metadata?.['virtual-bash-atime'] ?? 0)),
      mtimeNs: timestamp(Number(metadata.Metadata?.['virtual-bash-mtime'] ?? modified)), ctimeNs: timestamp(modified),
      ...(revision ? { revision } : {}) };
  };
  const retain = (entry: { key: string; type: Node['type']; metadata: S3HeadOutput; implicit?: boolean }, replace = false) => {
    let node = keys.get(entry.key);
    if (node && (replace || node.type !== entry.type || node.metadata.ETag !== entry.metadata.ETag)) { node.linked = false; node = undefined; }
    if (!node) {
      node = { ...entry, implicit: entry.implicit ?? false, token: Object.freeze({}) as FuseInode, linked: true, references: 0, opens: 0, pending: new Set() };
      nodes.set(node.token, node); keys.set(node.key, node);
    }
    node.metadata = entry.metadata;
    node.references++;
    return { ino: node.token, attr: stat(node) };
  };
  const body = async (node: Pick<Node, 'linked' | 'key' | 'metadata'>, controls: FsOptions, range?: { start: bigint; end: bigint }): Promise<{ source: ByteSource; metadata: S3HeadOutput; signal: AbortSignal; close: (reason?: unknown) => void }> => {
    if (!node.linked) throw new FsError('ENOENT');
    const controller = new AbortController();
    const cancellation = controls.signal ? composeAbortSignals([controls.signal, controller.signal]) : undefined;
    let releaseBody: (() => void) | undefined;
    const close = (reason?: unknown) => { controller.abort(reason); cancellation?.dispose(); releaseBody?.(); };
    const scoped = { ...controls, signal: cancellation?.signal ?? controller.signal };
    try {
      const response = client.capabilities?.streamingRead && client.getObjectStream
        ? request(scoped, () => client.getObjectStream!({ Bucket: bucket, Key: node.key, ...(node.metadata.ETag ? { IfMatch: node.metadata.ETag } : {}),
          ...(range && range.end > range.start && (range.start !== 0n || range.end !== BigInt(node.metadata.ContentLength!)) ? { Range: `bytes=${range.start}-${range.end - 1n}` } : {}) }, transportOptions(scoped)))
        : request(scoped, () => client.getObject({ Bucket: bucket, Key: node.key, ...(node.metadata.ETag ? { IfMatch: node.metadata.ETag } : {}) }, transportOptions(scoped)));
      const acquired = response.then(output => {
        const raw = output.Body;
        let source: ByteSource;
        if (raw instanceof Uint8Array) source = toByteSource(raw);
        else if (raw && typeof raw === 'object' && Symbol.asyncIterator in raw) {
          const iterator = raw[Symbol.asyncIterator]();
          let returned = false;
          releaseBody = () => {
            if (!returned) {
              returned = true;
              // A remote producer may never settle return(). Retire the response
              // immediately and observe cleanup without blocking cancellation.
              void Promise.resolve().then(() => iterator.return?.()).catch(() => {});
              try {
                if ('destroy' in raw && typeof raw.destroy === 'function'
                  && !('destroyed' in raw && raw.destroyed)) raw.destroy();
                else if (!iterator.return && 'cancel' in raw && typeof raw.cancel === 'function') void Promise.resolve(raw.cancel()).catch(() => {});
              } catch { /* Preserve the read or cancellation result. */ }
            }
          };
          source = { [Symbol.asyncIterator]: () => ({
            next: () => iterator.next(),
            async return() {
              releaseBody?.();
              return { done: true, value: undefined };
            },
          }) };
        }
        else if (raw && typeof raw === 'object' && 'transformToByteArray' in raw) source = { async *[Symbol.asyncIterator]() { yield await abortable(raw.transformToByteArray(), scoped.signal); } };
        else throw new FsError('EIO');
        const expectedSize = range ? Number(range.end - range.start) : node.metadata.ContentLength!;
        if (node.metadata.ETag && output.ETag !== node.metadata.ETag || controls.signal?.aborted
          || output.ContentLength !== undefined && output.ContentLength !== expectedSize) {
          const error = controls.signal?.aborted ? controls.signal.reason
            : new FsError(node.metadata.ETag && output.ETag !== node.metadata.ETag ? 'EAGAIN' : 'EIO');
          close(error);
          controls.signal?.throwIfAborted();
          throw error;
        }
        const metadata = output.ContentLength === undefined && node.metadata.ETag && output.ETag === node.metadata.ETag
          ? { ...output, ContentLength: node.metadata.ContentLength } : output;
        const iterator = source[Symbol.asyncIterator]();
        let received = 0;
        const checked: ByteSource = { [Symbol.asyncIterator]: () => ({
          async next() {
            const next = await iterator.next();
            if (next.done ? received !== expectedSize
              : !(next.value instanceof Uint8Array) || next.value.length > expectedSize - received) throw new FsError('EIO');
            if (!next.done) received += next.value.length;
            return next;
          },
          return: () => iterator.return?.() ?? Promise.resolve({ done: true, value: undefined }),
        }) };
        return { source: checked, metadata: range ? node.metadata : metadata, signal: scoped.signal, close };
      });
      return await abortable(acquired, scoped.signal);
    } catch (error) { close(); throw error; }
  };
  const put = async (key: string, bytes: Uint8Array, controls: FsOptions, etag: string | null | undefined, metadata: Record<string, string> = {}) => {
    writable();
    if (etag !== undefined && !client.capabilities?.conditionalPut) throw new FsError('ENOTSUP');
    const result = await request(controls, () => client.putObject({ Bucket: bucket, Key: key, Body: bytes, Metadata: metadata,
      ...(etag === null ? { IfNoneMatch: '*' as const } : etag ? { IfMatch: etag } : {}) }, transportOptions(controls)));
    const received = (result as { ETag?: unknown } | undefined)?.ETag;
    return { ContentLength: bytes.length, LastModified: new Date(), Metadata: metadata, ...(typeof received === 'string' ? { ETag: received } : {}) };
  };
  const flush = async (held: Handle, controls: FsOptions) => {
    if (held.failure) throw held.failure.error;
    if (!held.dirty) return;
    if (!held.node.linked) { held.dirty = false; return; }
    try {
      const current = await put(held.node.key, held.data!, controls, held.metadata.ETag,
        { ...held.metadata.Metadata });
      held.node.metadata = held.metadata = current; held.dirty = false;
    } catch (error) { held.failure = { error }; throw error; }
  };
  const queued = <Value>(held: Pick<Handle, 'queue'>, operation: () => Promise<Value>) => {
    const result = held.queue.then(operation); held.queue = result.then(() => {}, () => {}); return result;
  };
  const grow = (data: Uint8Array, length: number) => {
    if (length <= data.length) return data;
    // Each writable handle owns its buffer. Keep the view at the logical EOF;
    // spare capacity is zero-filled and never exposed by reads or publication.
    const capacity = data.buffer.byteLength - data.byteOffset;
    if (length <= capacity) return new Uint8Array(data.buffer, data.byteOffset, length);
    const storage = new Uint8Array(Math.min(Math.max(length, capacity * 2), maximum, options.maxReadBytes ?? Infinity));
    storage.set(data);
    return storage.subarray(0, length);
  };
  const acquire = async (node: Node, access: Handle['access'], controls: FsOptions, initial?: Uint8Array, range?: { start: bigint; end: bigint }) => {
    if (node.type !== 'file') throw new FsError('EISDIR');
    if (access !== 'read') writable();
    const opened = initial === undefined ? await body(node, controls, range) : undefined;
    const held: Handle = { node, access, metadata: opened?.metadata ?? node.metadata, position: range?.start ?? 0n, eof: false, dirty: false, pending: new Set(), queue: Promise.resolve(), ...(range ? { range } : {}) };
    try {
      if (access === 'read' && opened) { held.closeRead = opened.close; held.iterator = opened.source[Symbol.asyncIterator](); }
      else {
        try { held.data = initial ?? await collectBytes(opened!.source, { ...controls, maxBytes: Math.min(options.maxReadBytes ?? Infinity, maximum) }); }
        finally { opened?.close(); }
      }
      controls.signal?.throwIfAborted();
    } catch (error) {
      opened?.close();
      try { await held.iterator?.return?.(); } catch { /* Preserve the acquisition failure. */ }
      throw error;
    }
    const fh = Object.freeze({}) as FuseFileHandle;
    handles.set(fh, held); node.opens++;
    return fh;
  };
  const detach = (key: string) => { const node = keys.get(key); if (node) { node.linked = false; keys.delete(key); } };
  const reserveRemoval = (controls: FsOptions, count: number) => {
    const budget = removalBudget(controls)!;
    if (budget.deleted + count > (options.removalLimits?.maxDeleteObjects ?? Infinity)
      || budget.requests + count > (options.removalLimits?.maxRequests ?? Infinity)) {
      throw new FsError('EFBIG', { message: 'S3 removal delete or request budget exceeded' });
    }
    budget.deleted += count;
  };
  const remove = async (key: string, directory: boolean, controls: FsOptions, receipt?: FuseRevision) => {
    writable();
    const found = await lookup(key, controls);
    if (found.type !== (directory ? 'directory' : 'file')) throw new FsError(directory ? 'ENOTDIR' : 'EISDIR');
    if (directory) {
      const children = await listing(found.key, controls, '/', 'empty');
      if (children.contents.some(item => item.Key !== found.key) || children.prefixes.length) throw new FsError('ENOTEMPTY');
      if (!children.contents.some(item => item.Key === found.key)) throw new FsError('ENOENT');
    }
    const match = receipt === undefined ? undefined : revisions.get(receipt);
    if (receipt !== undefined && (!match || match.key !== found.key || match.etag !== found.metadata.ETag)) throw new FsError('EAGAIN');
    if (match && !client.capabilities?.conditionalDelete) throw new FsError('ENOTSUP');
    reserveRemoval(controls, 1);
    await request(controls, () => client.deleteObject({ Bucket: bucket, Key: found.key,
      ...(client.capabilities?.conditionalDelete && found.metadata.ETag ? { IfMatch: found.metadata.ETag } : {}) }, transportOptions(controls)));
    detach(found.key);
  };
  const core: FuseFileSystem = {
    root,
    destroy() {
      if (destruction) return destruction;
      closed = true;
      return destruction = Promise.resolve().then(async () => {
        await Promise.allSettled([...pending]);
        const cleanup = await Promise.allSettled([...handles.values()].map(async held => { held.closeRead?.(); await held.iterator?.return?.(); }));
        handles.clear(); directories.clear(); nodes.clear(); keys.clear();
        const failed = cleanup.find(result => result.status === 'rejected'); if (failed?.status === 'rejected') throw failed.reason;
      });
    },
    async lookup(parent, input, controls = {}) { const node = inode(parent), key = childKey(node, name(input)); return run(node, controls, async () => retain(await lookup(key, controls)), undefined, false, entry => { const acquired = nodes.get(entry.ino)!; acquired.references--; retire(acquired); }); },
    async forget(ino, count) { const node = inode(ino); if (!Number.isSafeInteger(count) || count < 0 || count > node.references) throw new FsError('EINVAL'); node.references -= count; retire(node); },
    async getattr(ino, fh, controls = {}) {
      const node = inode(ino), held = fh === undefined ? undefined : file(ino, fh);
      return run(node, controls, async () => {
        if (node === rootNode && prefix) node.metadata = await head(prefix, controls) ?? {};
        const attr = stat(node, held?.metadata, held?.dirty);
        if (controls.expected !== undefined) {
          const expected = revisions.get(controls.expected), actual = attr.revision && revisions.get(attr.revision);
          if (!actual) throw new FsError('ENOTSUP');
          if (!expected || expected.key !== actual.key || expected.etag !== actual.etag) throw new FsError('EAGAIN');
        }
        return attr;
      }, held);
    },
    async getpath(ino, controls = {}) { const node = inode(ino); return run(node, controls, async () => {
      if (node.type !== 'directory') throw new FsError('ENOTDIR'); if (!node.linked) throw new FsError('ENOENT');
      const relative = node.key.slice(prefix.length);
      return new BytePath(new TextEncoder().encode('/' + (relative.endsWith('/') ? relative.slice(0, -1) : relative)));
    }); },
    async access(ino, mask, controls = {}) {
      if (controls.synchronization !== undefined && controls.synchronization !== "data" && controls.synchronization !== "all") throw new FsError("EINVAL");
      const node = inode(ino), growth = controls.appendBytes;
      if (!Number.isInteger(mask) || mask < 0 || mask > 7) throw new FsError('EINVAL');
      if (growth !== undefined && (typeof growth !== 'bigint' || growth < 0n || growth > 0xffffffffffffffffn)) throw new FsError('EINVAL');
      if (mask & 1 && node.type === 'file') throw new FsError('EACCES');
      if (mask & 2) writable();
      await run(node, controls, async () => {
        if (mask & 2 && growth !== undefined && stat(node).size + growth > BigInt(Math.min(maximum, options.maxReadBytes ?? Infinity))) throw new FsError('EFBIG');
      });
    },
    async openReadRange(ino, start, endExclusive, controls = {}) {
      controls.signal?.throwIfAborted();
      if (typeof start !== 'bigint' || endExclusive !== undefined && typeof endExclusive !== 'bigint') throw new FsError('EINVAL');
      fileOffset(start); if (endExclusive !== undefined) { fileOffset(endExclusive); if (endExclusive < start) throw new FsError('EINVAL'); }
      const node = inode(ino);
      if (node.type !== 'file' || !client.capabilities?.streamingRead || !client.getObjectStream || !node.metadata.ETag) throw new FsError('ENOTSUP');
      const size = stat(node).size, stop = endExclusive === undefined || endExclusive > size ? size : endExclusive;
      const end = stop < start ? start : stop;
      if (end - start > BigInt(Math.min(maximum, Number.MAX_SAFE_INTEGER))) throw new FsError('EFBIG');
      return run(node, controls, () => acquire(node, 'read', controls, end === start && size !== 0n ? new Uint8Array() : undefined, { start, end }), undefined, false,
        async fh => { const held = handles.get(fh)!; handles.delete(fh); node.opens--; held.closeRead?.(); await held.iterator?.return?.(); retire(node); });
    },
    async open(ino, controls = {}) {
      unguarded(controls);
        if (controls.synchronization !== undefined && controls.synchronization !== "data" && controls.synchronization !== "all") throw new FsError("EINVAL"); const node = inode(ino), access = controls.access ?? 'read'; if (!['read', 'write', 'readwrite'].includes(access)) throw new FsError('EINVAL'); return run(node, controls, () => acquire(node, access, controls), undefined, false, async fh => { const held = handles.get(fh)!; handles.delete(fh); node.opens--; held.closeRead?.(); await held.iterator?.return?.(); retire(node); }); },
    async create(parent, input, controls) {
        if (controls.synchronization !== undefined && controls.synchronization !== "data" && controls.synchronization !== "all") throw new FsError("EINVAL");
      controls = { ...controls }; writable();
      if (controls.ancestors?.length || controls.ownCleanup || controls.expected !== undefined) throw new FsError('ENOTSUP');
      const node = inode(parent), key = childKey(node, name(input)), access = controls.access ?? 'write';
      if (!['w', 'wx', 'a', 'ax'].includes(controls.flag) || !['read', 'write', 'readwrite'].includes(access)) throw new FsError('EINVAL');
      if (controls.mode !== undefined && (!Number.isInteger(controls.mode) || controls.mode < 0 || controls.mode > 0o7777)) throw new FsError('EINVAL');
      return run(node, controls, async () => {
        let prior: Awaited<ReturnType<typeof lookup>> | undefined;
        try { prior = await lookup(key, controls); } catch (error) { if (!(error instanceof FsError) || error.code !== 'ENOENT') throw error; }
        if (prior && (controls.flag === 'wx' || controls.flag === 'ax')) throw new FsError('EEXIST');
        if (prior?.type === 'directory') throw new FsError('EISDIR');
        const creation = prior ? controls.flag === 'w' ? 'truncated' as const : 'opened' as const : 'created' as const;
        const metadata = creation === 'opened' ? prior!.metadata : await put(key, new Uint8Array(), controls,
          controls.flag === 'wx' || controls.flag === 'ax' || controls.flag === 'a' ? null : client.capabilities?.conditionalPut ? prior?.metadata.ETag ?? null : undefined,
          { ...(prior?.metadata.Metadata ?? {}), ...(controls.mode === undefined || prior ? {} : { 'virtual-bash-mode': String(controls.mode) }) }).catch(error => {
            controls.signal?.throwIfAborted();
            const cause = error instanceof FsError ? error.cause as { name?: string; code?: string; $metadata?: { httpStatusCode?: number } } | undefined : undefined;
            if ((controls.flag === 'wx' || controls.flag === 'ax') && error instanceof FsError && error.code === 'EAGAIN'
              && (cause?.$metadata?.httpStatusCode === 412 || (cause?.code ?? cause?.name) === 'PreconditionFailed')) {
              throw new FsError('EEXIST', { cause: error.cause });
            }
            throw error;
          });
        const entry = retain({ key, type: 'file', metadata }, creation !== 'opened');
        try { return { ...entry, fh: await acquire(nodes.get(entry.ino)!, access, controls, creation === 'opened' ? undefined : new Uint8Array()), creation }; }
        catch (error) { const held = nodes.get(entry.ino)!; held.references--; retire(held); throw error; }
      }, undefined, true);
    },
    async fileInfo(ino, fh, controls = {}) { const held = file(ino, fh); return run(held.node, controls, async () => ({ seekable: held.range === undefined && held.data !== undefined, wholeFile: true, appendPosition: held.range === undefined && held.data !== undefined, publication: 'conditional' as const }), held); },
    async probeRead(ino, fh, controls = {}) { const held = file(ino, fh); return run(held.node, controls, async () => held.eof || held.data !== undefined || held.remainder?.length ? 'ready' as const : 'unknown' as const, held); },
    async seekEnd(ino, fh, controls = {}) { const held = file(ino, fh); return run(held.node, controls, async () => { if (!held.data || held.range) throw new FsError('ESPIPE'); return BigInt(held.data.length); }, held); },
    async read(ino, fh, offset, size, controls = {}) {
      const held = file(ino, fh);
      if (held.access === 'write') throw new FsError('EBADF');
      if (typeof offset !== 'bigint' || !Number.isSafeInteger(size) || size < 0) throw new FsError('EINVAL'); fileOffset(offset);
      return run(held.node, controls, () => queued(held, async () => {
        controls.signal?.throwIfAborted();
        if (held.failure) throw held.failure.error;
        if (held.range && (offset < held.range.start || offset > held.range.end)) throw new FsError('EINVAL');
        if (held.data) return offset >= BigInt(held.data.length) ? new Uint8Array() : held.data.slice(Number(offset), Number(offset) + size);
        if (offset !== held.position) throw new FsError('ESPIPE');
        if (!size || held.range && offset === held.range.end) return new Uint8Array();
        const iterator = held.iterator!;
        const reader = readBytes({ [Symbol.asyncIterator]: () => iterator }, controls.signal);
        try {
          while (!held.remainder?.length && !held.eof) {
            const next = await reader.next();
            if (held.range && (next.done ? held.position !== held.range.end : BigInt(next.value.length) > held.range.end - held.position)) throw new FsError('EIO');
            held.eof = !!next.done; if (!next.done) held.remainder = next.value;
          }
        } catch (error) {
          held.closeRead?.(error);
          await held.iterator?.return?.();
          delete held.iterator;
          held.failure = { error };
          throw error;
        }
        controls.signal?.throwIfAborted();
        const result = held.remainder?.slice(0, Math.min(size, 65536)) ?? new Uint8Array();
        if (held.remainder) held.remainder = held.remainder.subarray(result.length); held.position += BigInt(result.length);
        if (held.position - (held.range?.start ?? 0n) > BigInt(Math.min(maximum, Number.MAX_SAFE_INTEGER))) throw new FsError('EFBIG');
        return result;
      }), held);
    },
    async write(ino, fh, offset, input, controls = {}) {
      unguarded(controls);
      const held = file(ino, fh); writable();
      if (held.access === 'read' || !held.data) throw new FsError('EBADF');
      if (typeof offset !== 'bigint' || !(input instanceof Uint8Array)) throw new FsError('EINVAL'); fileOffset(offset);
      if (offset + BigInt(input.length) > BigInt(Math.min(maximum, options.maxReadBytes ?? Infinity))) throw new FsError('EFBIG');
      const bytes = new Uint8Array(input);
      return run(held.node, controls, () => queued(held, async () => {
        if (!bytes.length) return 0;
        const data = grow(held.data!, Number(offset) + bytes.length); data.set(bytes, Number(offset));
        held.data = data; held.dirty = true; held.metadata = { ...held.metadata, ContentLength: data.length };
        return bytes.length;
      }), held, true);
    },
    async append(ino, fh, input, controls = {}) {
      unguarded(controls);
      const held = file(ino, fh); writable();
      if (held.access === 'read' || !held.data) throw new FsError('EBADF'); if (!(input instanceof Uint8Array)) throw new FsError('EINVAL');
      const bytes = new Uint8Array(input);
      return run(held.node, controls, () => queued(held, async () => {
        if (held.data!.length + bytes.length > Math.min(maximum, options.maxReadBytes ?? Infinity)) throw new FsError('EFBIG');
        const data = grow(held.data!, held.data!.length + bytes.length); data.set(bytes, held.data!.length);
        held.data = data; held.dirty = true; held.metadata = { ...held.metadata, ContentLength: data.length };
        return { count: bytes.length, position: BigInt(data.length) };
      }), held, true);
    },
    async flush(ino, fh, controls = {}) { const held = file(ino, fh); await run(held.node, controls, () => queued(held, () => flush(held, controls)), held, true); },
    async setattr(ino, attributes, fh, controls = {}) {
      attributes = { ...attributes }; writable();
      const node = inode(ino), held = fh === undefined ? undefined : file(ino, fh);
      for (const binding of controls.ancestors ?? []) {
        if (binding.parent !== root || binding.ino !== ino || childKey(rootNode, name(binding.name)) !== node.key || controls.expected === undefined) throw new FsError('ENOTSUP');
      }
      if (controls.expected !== undefined) {
        if (!client.capabilities?.conditionalPut) throw new FsError('ENOTSUP');
        const receipt = revisions.get(controls.expected);
        if (!receipt || receipt.key !== node.key || receipt.etag !== (held?.metadata ?? node.metadata).ETag) throw new FsError('EAGAIN');
      }
      if (attributes.mode !== undefined || Object.keys(attributes).some(key => !['size', 'atimeNs', 'mtimeNs'].includes(key))) throw new FsError('ENOTSUP');
      if (attributes.size !== undefined) {
        if (typeof attributes.size !== 'bigint' || attributes.size < 0n) throw new FsError('EINVAL');
        if (node.type === 'directory') throw new FsError('EISDIR');
        if (attributes.size > BigInt(Math.min(maximum, options.maxReadBytes ?? Infinity))) throw new FsError('EFBIG');
      }
      const times: Record<string, string> = {};
      for (const field of ['atimeNs', 'mtimeNs'] as const) {
        const value = attributes[field]; if (value === undefined) continue;
        if (typeof value !== 'bigint') throw new FsError('EINVAL');
        const milliseconds = Number(value / 1000000n) + Number(value % 1000000n) / 1000000;
        if (!Number.isFinite(milliseconds) || BigInt(Math.trunc(milliseconds)) * 1000000n + BigInt(Math.round(milliseconds % 1 * 1000000)) !== value) throw new FsError('ENOTSUP');
        times[field === 'atimeNs' ? 'virtual-bash-atime' : 'virtual-bash-mtime'] = String(milliseconds);
      }
      if (held?.access === 'read') throw new FsError('EBADF');
      if (!held && !client.capabilities?.conditionalPut) throw new FsError('ENOTSUP');
      return run(node, controls, async () => {
        const update = async () => {
          if (controls.expected !== undefined) {
            const receipt = revisions.get(controls.expected);
            if (held?.dirty || !receipt || receipt.key !== node.key || receipt.etag !== (held?.metadata ?? node.metadata).ETag) throw new FsError('EAGAIN');
          }
          const metadata = { ...(held?.metadata ?? node.metadata).Metadata, ...times };
          if (attributes.size !== undefined && attributes.mtimeNs === undefined) delete metadata['virtual-bash-mtime'];
          let data = held?.data;
          if (!data) {
            if (!node.linked) throw new FsError('ENOENT');
            if (node.type === 'directory' || attributes.size === 0n) data = new Uint8Array();
            else {
              const opened = await body(node, controls);
              try { data = await collectBytes(opened.source, { ...controls, maxBytes: Math.min(maximum, options.maxReadBytes ?? Infinity) }); }
              finally { opened.close(); }
            }
          }
          if (attributes.size !== undefined) { const resized = new Uint8Array(Number(attributes.size)); resized.set(data.subarray(0, resized.length)); data = resized; }
          if (held) { held.data = data; held.metadata = { ...held.metadata, Metadata: metadata, ContentLength: data.length }; held.dirty = true; return stat(node, held.metadata, true); }
          if (!node.key) throw new FsError('ENOTSUP');
          if (node.type === 'file' && !node.metadata.ETag) throw new FsError('ENOTSUP');
          node.metadata = await put(node.key, data, controls, node.metadata.ETag ?? null, metadata);
          node.implicit = false;
          return stat(node);
        };
        return held ? queued(held, update) : update();
      }, held, true);
    },
    async fsync(ino, fh, _dataOnly, controls = {}) { const held = file(ino, fh); await run(held.node, controls, () => queued(held, () => flush(held, controls)), held, true); },
    async release(ino, fh, options) { const held = file(ino, fh); handles.delete(fh); await run(held.node, {}, async () => {
      await Promise.allSettled([...held.pending]);
      try { if (!held.failure && !options?.discard) await flush(held, {}); } finally { try { held.closeRead?.(); await held.iterator?.return?.(); } finally { held.node.opens--; } }
    }); retire(held.node); },
    async readlink(ino, controls = {}) { inode(ino); controls.signal?.throwIfAborted(); throw new FsError('EINVAL'); },
    async mkdir(parent, input, mode = 0o777, controls = {}) { writable(); const node = inode(parent), key = childKey(node, name(input));
      if (controls.restoreMode !== undefined || controls.ancestors?.length || controls.ownCleanup || controls.expected !== undefined && controls.expected !== null) throw new FsError('ENOTSUP');
      if (controls.materialize && (!client.capabilities?.conditionalPut || controls.expected !== undefined)) throw new FsError('ENOTSUP');
      if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) throw new FsError('EINVAL');
      if (new TextEncoder().encode(key + '/').length > 1024) throw new FsError('ENAMETOOLONG');
      return run(node, controls, async () => {
        let found;
        try { found = await lookup(key, controls); } catch (error) { if (!(error instanceof FsError) || error.code !== 'ENOENT') throw error; }
        if (found && (!controls.materialize || found.type !== 'directory')) throw new FsError('EEXIST');
        const adopt = (metadata: S3HeadOutput) => {
          const retained = keys.get(key + '/');
          if (controls.materialize && retained?.implicit) { retained.metadata = metadata; retained.implicit = false; }
          return retain({ key: key + '/', type: 'directory', metadata });
        };
        if (found && !found.implicit) return adopt(found.metadata);
        let metadata;
        try { metadata = await put(key + '/', new Uint8Array(), controls, client.capabilities?.conditionalPut ? null : undefined, { 'virtual-bash-mode': String(mode) }); }
        catch (error) {
          if (!controls.materialize || !(error instanceof FsError) || error.code !== 'EAGAIN') throw error;
          const raced = await lookup(key, controls);
          if (raced.type !== 'directory' || raced.implicit) throw error;
          return adopt(raced.metadata);
        }
        if (controls.materialize) return adopt(metadata);
        return retain({ key: key + '/', type: 'directory', metadata });
      }, undefined, true);
    },
    async unlink(parent, input, controls = {}) { controls = { ...controls, removal: controls.removal ?? { active: true } }; const node = inode(parent), key = childKey(node, name(input)); if (controls.ancestors?.length || controls.returnReceipt) throw new FsError('ENOTSUP'); await run(node, controls, () => remove(key, false, controls, controls.expected), undefined, true); },
    async rmdir(parent, input, controls = {}) { controls = { ...controls, removal: controls.removal ?? { active: true } }; const node = inode(parent), key = childKey(node, name(input)); if (controls.ancestors?.length || controls.returnReceipt) throw new FsError('ENOTSUP'); await run(node, controls, () => remove(key, true, controls, controls.expected), undefined, true); },
    async removeRecursive(parent, input, controls = {}) {
      controls = { ...controls, removal: controls.removal ?? { active: true } }; writable();
      if (controls.ancestors?.length || controls.expected !== undefined || controls.returnReceipt) throw new FsError('ENOTSUP');
      const node = inode(parent), key = childKey(node, name(input));
      await run(node, controls, async () => {
        const found = await lookup(key, controls);
        if (found.type !== 'directory') throw new FsError('ENOTDIR');
        const objects = new Map((await listing(found.key, controls)).contents.map(item => [item.Key!, item]));
        for (const [key, item] of objects) {
          const parts = (key.endsWith('/') ? key.slice(0, -1) : key).split('/');
          const encoded = new TextEncoder().encode(key);
          if (encoded.length > 1024 || new TextDecoder().decode(encoded) !== key
            || parts.some(part => !part || part === '.' || part === '..')) throw new FsError('ENOTSUP');
          if (key.endsWith('/') && (item.Size !== 0 || objects.has(key.slice(0, -1)))) throw new FsError('ENOTSUP');
          parts.pop();
          while (parts.length) {
            if (objects.has(parts.join('/'))) throw new FsError('ENOTSUP');
            parts.pop();
          }
        }
        reserveRemoval(controls, objects.size);
        for (const item of objects.values()) {
          await request(controls, () => client.deleteObject({ Bucket: bucket, Key: item.Key!,
            ...(client.capabilities?.conditionalDelete && item.ETag ? { IfMatch: item.ETag } : {}) }, transportOptions(controls)));
          detach(item.Key!);
        }
        // Implicit ancestors have no object to delete. Retained inodes stay
        // alive, but can no longer create children in the removed namespace.
        for (const key of [...keys.keys()]) if (key.startsWith(found.key)) detach(key);
      }, undefined, true);
    },
    async rename(parent, input, destination, target, controls = {}) {
      controls = { ...controls }; writable();
      if (controls.ancestors?.length) throw new FsError('ENOTSUP');
      const node = inode(parent), other = inode(destination), from = childKey(node, name(input)), to = childKey(other, name(target));
      const conditionalCopy = client.capabilities?.conditionalCopy === true;
      const streamingCopy = client.capabilities?.streamingRead === true && client.getObjectStream !== undefined
        && client.capabilities?.streamingWrite === true && client.putObjectStream !== undefined;
      if (!client.capabilities?.conditionalDelete || !conditionalCopy && !client.capabilities?.conditionalPut || options.allowNonAtomicRename === false) throw new FsError('ENOTSUP');
      return run(node, controls, () => run(other, controls, async () => {
        const source = await lookup(from, controls);
        if (from === to) {
          if (controls.noReplace) throw new FsError('EEXIST');
          return;
        }
        if (source.type === 'directory' && to.startsWith(source.key)) throw new FsError('EINVAL');
        const objects = source.type === 'file' ? [{ Key: source.key, ETag: source.metadata.ETag, Size: source.metadata.ContentLength }] : (await listing(source.key, controls)).contents;
        let existing: Awaited<ReturnType<typeof lookup>> | undefined;
        try { existing = await lookup(to, controls); } catch (error) { if (!(error instanceof FsError) || error.code !== 'ENOENT') throw error; }
        if (existing && controls.noReplace) throw new FsError('EEXIST');
        if (existing && existing.type !== source.type) throw new FsError(existing.type === 'directory' ? 'EISDIR' : 'ENOTDIR');
        if (existing?.type === 'directory' && (await listing(existing.key, controls)).contents.some(item => item.Key !== existing!.key)) throw new FsError('ENOTEMPTY');
        const destinationKey = source.type === 'directory' ? to + '/' : to;
        const transfers = objects.map(item => {
          if (!item.Key || !item.ETag || !Number.isSafeInteger(item.Size) || item.Size! < 0 || item.Size! > 5_000_000_000) throw new FsError('ENOTSUP');
          if (!conditionalCopy && item.Size! > (streamingCopy ? maximum : Math.min(maximum, options.maxReadBytes ?? Infinity))) throw new FsError('EFBIG');
          const key = destinationKey + item.Key.slice(source.key.length);
          if (new TextEncoder().encode(key).length > 1024) throw new FsError('ENAMETOOLONG');
          const target = key === destinationKey ? existing?.metadata : undefined;
          if (target && !target.ETag) throw new FsError('ENOTSUP');
          return { source: item.Key, key, etag: item.ETag, size: item.Size!, expected: target?.ETag ?? null, nextEtag: '' };
        });
        const copied: string[] = [], deleted: string[] = [];
        let phase: 'copy' | 'delete' = 'copy';
        try {
          for (const item of transfers) {
            const condition = item.expected === null ? { IfNoneMatch: '*' as const } : { IfMatch: item.expected };
            let nextEtag: unknown;
            if (conditionalCopy) {
              const copy = await request(controls, () => client.copyObject({ Bucket: bucket, Key: item.key, CopySource: encodeCopySource(bucket, item.source), CopySourceIfMatch: item.etag,
                MetadataDirective: 'COPY', ...condition }, transportOptions(controls)));
              detach(item.key);
              nextEtag = copy.CopyObjectResult?.ETag;
              if (typeof nextEtag === 'string' && nextEtag) copied.push(item.key);
            } else {
              const opened = await body({ key: item.source, linked: true, metadata: { ETag: item.etag, ContentLength: item.size } }, controls);
              const iterator = opened.source[Symbol.asyncIterator]();
              let started = false, finished = false;
              const upload = (async function* () {
                started = true;
                let length = 0;
                for await (const chunk of readBytes({ [Symbol.asyncIterator]: () => iterator }, opened.signal)) {
                  if (chunk.length > item.size - length) throw new FsError('EIO');
                  length += chunk.length;
                  for (let offset = 0; offset < chunk.length; offset += 65536) yield chunk.slice(offset, offset + 65536);
                }
                if (length !== item.size) throw new FsError('EIO');
                finished = true;
              })();
              try {
                if (opened.metadata.ContentLength !== undefined && opened.metadata.ContentLength !== item.size) throw new FsError('EIO');
                const input = { Bucket: bucket, Key: item.key, ...condition, ...(opened.metadata.Metadata === undefined ? {} : { Metadata: { ...opened.metadata.Metadata } }) };
                const output = streamingCopy
                  ? await request(controls, () => client.putObjectStream!({ ...input, Body: upload }, transportOptions(controls)))
                  : await request(controls, async () => client.putObject({ ...input, Body: await collectBytes(upload, { signal: opened.signal, maxBytes: Math.min(maximum, options.maxReadBytes ?? Infinity) }) }, transportOptions(controls)));
                if (!finished) throw new FsError('EIO');
                copied.push(item.key); detach(item.key);
                nextEtag = (output as { ETag?: unknown } | undefined)?.ETag;
              } finally {
                opened.close();
                // Abort readBytes before retiring its iterator; an uncooperative
                // remote producer must not keep a failed transfer alive.
                void Promise.resolve().then(() => started ? upload.return(undefined) : iterator.return?.()).catch(() => {});
              }
            }
            if (typeof nextEtag !== 'string' || !nextEtag) throw new FsError('EIO');
            item.nextEtag = nextEtag;
          }
          phase = 'delete';
          for (const item of transfers) {
            await request(controls, () => client.deleteObject({ Bucket: bucket, Key: item.source, IfMatch: item.etag }, transportOptions(controls)));
            deleted.push(item.source);
            const retained = keys.get(item.source);
            if (retained) {
              keys.delete(item.source); retained.key = item.key;
              retained.metadata = { ...retained.metadata, ETag: item.nextEtag }; keys.set(item.key, retained);
              for (const held of handles.values()) if (held.node === retained && held.metadata.ETag === item.etag) held.metadata = { ...held.metadata, ETag: item.nextEtag };
            }
          }
        } catch (error) {
          throw new S3RenameError('/' + from.slice(prefix.length), '/' + to.slice(prefix.length), phase, copied, deleted,
            controls.signal?.aborted ? new FsError('ECANCELED', { cause: controls.signal.reason })
              : error instanceof FsError ? error : new FsError('EIO', { cause: error }));
        }
        if (source.type === 'directory') for (const [key, retained] of [...keys]) if (key === source.key || key.startsWith(source.key)) {
          const moved = destinationKey + key.slice(source.key.length);
          detach(moved); keys.delete(key); retained.key = moved; keys.set(moved, retained);
        }
      }, undefined, true), undefined, true);
    },
    async publish(parent, input, source, controls) {
      controls = { ...controls }; writable();
      const node = inode(parent), key = childKey(node, name(input));
      if (controls.ancestors?.length || controls.backup || controls.preserveIdentity || controls.remove?.length || controls.ownCleanup) throw new FsError('ENOTSUP');
      if (controls.atimeNs !== undefined || controls.mtimeNs !== undefined) throw new FsError('ENOTSUP');
      if (controls.mode !== undefined && (!Number.isInteger(controls.mode) || controls.mode < 0 || controls.mode > 0o7777)) throw new FsError('EINVAL');
      if (controls.maxBytes !== undefined && controls.maxBytes !== Infinity && (!Number.isSafeInteger(controls.maxBytes) || controls.maxBytes < 0)) throw new FsError('EINVAL');
      const receipt = controls.expected === null ? null : revisions.get(controls.expected);
      if (receipt === undefined || receipt !== null && receipt.key !== key) throw new FsError('EAGAIN');
      if (!client.capabilities?.conditionalPut) throw new FsError('ENOTSUP');
      return run(node, controls, async () => {
        try { if ((await lookup(key, controls)).type === 'directory') throw new FsError('EISDIR'); } catch (error) { if (!(error instanceof FsError) || error.code !== 'ENOENT') throw error; }
        const limit = Math.min(maximum, controls.maxBytes ?? Infinity);
        const attributes: Record<string, string> = controls.mode === undefined ? {} : { 'virtual-bash-mode': String(controls.mode) };
        let metadata: S3HeadOutput;
        if (client.capabilities?.streamingWrite && client.putObjectStream) {
          let length = 0, complete = false, sourceFailed = false, sourceError: unknown;
          const controller = new AbortController();
          const cancellation = controls.signal ? composeAbortSignals([controls.signal, controller.signal]) : undefined;
          const scoped = { ...controls, signal: cancellation?.signal ?? controller.signal };
          const producer = readBytes(source, scoped.signal);
          const input = (async function* () {
            try {
              for await (const bytes of producer) {
                if (bytes.length > limit - length) throw new FsError('EFBIG');
                for (let offset = 0; offset < bytes.length; offset += 65536) {
                  const chunk = bytes.slice(offset, offset + 65536); length += chunk.length; yield chunk;
                }
              }
              complete = true;
            } catch (error) { sourceFailed = true; sourceError = error; throw error; }
          })();
          let output: unknown;
          try {
            output = await request(scoped, () => abortable(client.putObjectStream!({ Bucket: bucket, Key: key, Body: input, Metadata: attributes,
              ...(receipt === null ? { IfNoneMatch: '*' as const } : { IfMatch: receipt.etag }) }, transportOptions(scoped)), scoped.signal));
            if (sourceFailed) throw sourceError;
            if (!complete) throw new FsError('EIO', { message: 'S3 transport did not consume the complete upload' });
          }
          catch (error) { if (sourceFailed) throw sourceError; throw error; }
          finally {
            controller.abort(); cancellation?.dispose();
            await producer.return(undefined);
            await input.return(undefined);
          }
          const etag = (output as { ETag?: unknown } | undefined)?.ETag;
          metadata = { ContentLength: length, LastModified: new Date(), Metadata: attributes, ...(typeof etag === 'string' ? { ETag: etag } : {}) };
        } else {
          const data = await collectBytes(source, { ...controls, maxBytes: limit });
          metadata = await put(key, data, controls, receipt?.etag ?? null, attributes);
        }
        return retain({ key, type: 'file', metadata }, true);
      }, undefined, true);
    },
    async opendir(ino, controls = {}) {
      const node = inode(ino); if (node.type !== 'directory') throw new FsError('ENOTDIR');
      return run(node, controls, async () => {
        const dh = Object.freeze({}) as FuseDirectoryHandle;
        directories.set(dh, { node, entries: [], base: 0n, issued: 0n, started: false, eof: false,
          pages: 0, count: 0, tokens: new Set(), seen: new Map(), pending: new Set(), queue: Promise.resolve() });
        node.opens++; return dh;
      }, undefined, false, dh => { directories.delete(dh); node.opens--; retire(node); });
    },
    async readdir(ino, dh, offset, maximum, controls = {}) {
      controls = { ...controls };
      const node = inode(ino), held = directories.get(dh); if (!held || held.node !== node) throw new FsError('EBADF');
      if (typeof offset !== 'bigint' || offset < 0n || !Number.isSafeInteger(maximum) || maximum < 0) throw new FsError('EINVAL');
      return run(node, controls, () => queued(held, async () => {
        controls.signal?.throwIfAborted();
        if (offset > held.issued) throw new FsError('EINVAL');
        if (!maximum) return { entries: [], eof: false };
        if (offset < held.base) {
          held.entries = []; held.base = 0n; held.started = held.eof = false;
          delete held.token; held.pages = held.count = 0; held.tokens.clear(); held.seen.clear();
        }
        while (offset >= held.base + BigInt(held.entries.length)) {
          if (held.eof) {
            if (offset > held.base + BigInt(held.entries.length)) throw new FsError('EAGAIN');
            return { entries: [], eof: true };
          }
          const pageSize = Math.min(options.pageSize ?? 1000, (options.maxListEntries ?? Infinity) - held.count + 1);
          if (pageSize < 1) throw new FsError('EFBIG');
          const page = await request(controls, () => abortable(client.listObjectsV2({ Bucket: bucket, Prefix: node.key, Delimiter: '/',
            MaxKeys: pageSize, ...(held.started && held.token ? { ContinuationToken: held.token } : {}) }, transportOptions(controls)), controls.signal));
          controls.signal?.throwIfAborted();
          const count = (page.Contents?.length ?? 0) + (page.CommonPrefixes?.length ?? 0);
          if (count > pageSize || typeof page.IsTruncated !== 'boolean') throw new FsError('EIO');
          if (++held.pages > (options.maxListEntries ?? Infinity) || (held.count += count) > (options.maxListEntries ?? Infinity)) throw new FsError('EFBIG');
          const token = page.NextContinuationToken, eof = !page.IsTruncated;
          if (!eof && (typeof token !== 'string' || !token || held.tokens.has(token))) throw new FsError('EIO');
          // Copy the service page before any await or caller can mutate it.
          const candidates: { key: string; type: Node['type'] }[] = [];
          for (const item of page.Contents ?? []) {
            if (typeof item.Key !== 'string' || !item.Key.startsWith(node.key)
              || !Number.isSafeInteger(item.Size) || item.Size! < 0
              || item.Key.slice(node.key.length).includes('/')) throw new FsError('EIO');
            if (item.Key !== node.key) candidates.push({ key: item.Key, type: 'file' });
          }
          for (const item of page.CommonPrefixes ?? []) {
            if (typeof item.Prefix !== 'string' || !item.Prefix.startsWith(node.key) || !item.Prefix.endsWith('/')
              || item.Prefix.slice(node.key.length, -1).includes('/')) throw new FsError('EIO');
            candidates.push({ key: item.Prefix.slice(0, -1), type: 'directory' });
          }
          const ordered = client.capabilities?.orderedList === true;
          let lastKey = node.key;
          if (ordered) for (const candidate of candidates) {
            const key = candidate.key + (candidate.type === 'directory' ? '/' : '');
            if (compareKeys(key, lastKey) > 0) lastKey = key;
          }
          const entries: FuseDirectoryEntry[] = [];
          const seen = new Map<string, Node['type']>();
          const base = held.base + BigInt(held.entries.length);
          for (const candidate of candidates) {
            const bytes = new TextEncoder().encode(candidate.key.slice(node.key.length));
            if (!bytes.length || bytes.includes(0) || candidate.key.slice(node.key.length) === '.' || candidate.key.slice(node.key.length) === '..') throw new FsError('ENOTSUP');
            name(bytes);
            const previous = seen.get(candidate.key) ?? held.seen.get(candidate.key);
            if (previous !== undefined) {
              if (previous !== candidate.type) throw new FsError('ENOTSUP', { message: 'S3 file/prefix collision' });
              continue;
            }
            // A complete first page proves absence without ordering guarantees.
            // Ordered listings also prove absence before their last key: directory
            // counterparts are earlier files; only file prefixes beyond this page
            // need a probe. Keep those probes before issuing any directory cookies.
            if ((held.started || !eof) && (!ordered
              || candidate.type === 'file' && !eof && compareKeys(candidate.key + '/', lastKey) > 0)) {
              if (candidate.type === 'file') {
                const children = await listing(candidate.key + '/', controls, '/', 'first');
                if (children.contents.length || children.prefixes.length) throw new FsError('ENOTSUP', { message: 'S3 file/prefix collision' });
              } else if (await head(candidate.key, controls)) throw new FsError('ENOTSUP', { message: 'S3 file/prefix collision' });
            }
            seen.set(candidate.key, candidate.type);
            entries.push({ name: bytes, type: candidate.type, nextOffset: base + BigInt(entries.length + 1) });
          }
          controls.signal?.throwIfAborted();
          for (const [key, type] of seen) held.seen.set(key, type);
          held.entries = entries; held.base = base; held.started = true; held.eof = eof;
          if (token !== undefined) { held.token = token; held.tokens.add(token); }
        }
        const entries = held.entries.slice(Number(offset - held.base), Number(offset - held.base) + maximum)
          .map(entry => ({ ...entry, name: new Uint8Array(entry.name) }));
        const next = entries.at(-1)!.nextOffset;
        if (next > held.issued) held.issued = next;
        return { entries, eof: held.eof && next === held.base + BigInt(held.entries.length) };
      }), held);
    },
    async releasedir(ino, dh) { const node = inode(ino), held = directories.get(dh); if (!held || held.node !== node) throw new FsError('EBADF'); directories.delete(dh);
      await run(node, {}, async () => { await Promise.allSettled([...held.pending]); node.opens--; }); retire(node); },
  };
  registerFuseIdentity(core, ino => {
    const node = inode(ino);
    const owned = node.linked ? ownedS3HeadIdentity(node.metadata, node.key) : undefined;
    return owned ?? { domain: core, node };
  });
  return core;
}
