import { fuseCommitGuard } from "../fuse-atomic.js";
import { registerFuseIdentity } from "../fuse-identity.js";
import { FsError } from '../../contracts/errors.js';
import type { FsOptions } from '../../contracts/filesystem.js';
import type { FuseFileSystem, FuseInode, FuseFileHandle, FuseDirectoryHandle, FuseRevision, FuseStat, FuseDirectoryEntry, FuseMutationOptions } from '../../contracts/fuse.js';
import { BytePath, fileOffset } from '../../contracts/object.js';
import { collectBytes, readBytes, toByteSource, type ByteSource } from '../../contracts/io.js';
import type { S3FileSystemOptions } from './filesystem.js';
import { encodeCopySource, type S3HeadOutput, type S3ObjectSummary } from './transport.js';

interface Node {
  token: FuseInode; key: string; type: 'file' | 'directory'; metadata: S3HeadOutput;
  implicit: boolean;
  linked: boolean; references: number; opens: number; pending: Set<Promise<unknown>>;
}
interface Handle {
  node: Node; access: 'read' | 'write' | 'readwrite'; metadata: S3HeadOutput; data?: Uint8Array;
  iterator?: AsyncIterator<Uint8Array>; remainder?: Uint8Array; position: bigint; eof: boolean; dirty: boolean;
  pending: Set<Promise<unknown>>; queue: Promise<void>;
  failure?: { error: unknown };
}

/** S3 keys and validators are native transport authority. No operation calls
 * the pathname FileSystem facade. Read handles own the acquired response body;
 * writable handles publish their bounded private image conditionally on flush. */
export function createS3FuseFileSystem(options: S3FileSystemOptions, admit: (options: FsOptions) => void): FuseFileSystem {
  const unguarded = (controls: FuseMutationOptions) => {
    if (controls.ancestors?.length || controls.entries?.length || Reflect.get(controls, fuseCommitGuard)) throw new FsError("ENOTSUP");
  };
  const client = options.transport, bucket = options.bucket;
  const prefix = !options.prefix ? '' : options.prefix.endsWith('/') ? options.prefix : options.prefix + '/';
  const domain = Object.freeze({});
  const root = Object.freeze({}) as FuseInode;
  const nodes = new Map<FuseInode, Node>();
  const keys = new Map<string, Node>();
  const handles = new Map<FuseFileHandle, Handle>();
  const directories = new Map<FuseDirectoryHandle, { node: Node; entries: FuseDirectoryEntry[]; pending: Set<Promise<unknown>> }>();
  const revisions = new WeakMap<FuseRevision, { key: string; etag: string }>();
  const metadataRevisions = new WeakMap<Node, FuseRevision>();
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
    controls.signal?.throwIfAborted(); admit(controls);
    try { return await operation(); }
    catch (error) {
      if (controls.signal?.aborted) throw controls.signal.reason;
      if (error instanceof FsError) throw error;
      const record = error as { name?: string; code?: string; $metadata?: { httpStatusCode?: number } };
      const status = record?.$metadata?.httpStatusCode, name = record?.code ?? record?.name;
      const code = status === 404 || name === 'NoSuchKey' || name === 'NotFound' ? 'ENOENT'
        : status === 401 || status === 403 || name === 'AccessDenied' ? 'EACCES'
        : status === 409 || status === 412 || name === 'PreconditionFailed' ? 'EAGAIN'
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
    try { return await request(controls, () => client.headObject({ Bucket: bucket, Key: key }, transportOptions(controls))); }
    catch (error) { if (error instanceof FsError && error.code === 'ENOENT') return undefined; throw error; }
  };
  const listing = async (key: string, controls: FsOptions, delimiter?: string, onlyOne = false) => {
    const contents: S3ObjectSummary[] = [], prefixes: string[] = [], seen = new Set<string>();
    let token: string | undefined;
    do {
      const page = await request(controls, () => client.listObjectsV2({ Bucket: bucket, Prefix: key,
        MaxKeys: onlyOne ? 1 : options.pageSize ?? 1000, ...(delimiter ? { Delimiter: delimiter } : {}), ...(token ? { ContinuationToken: token } : {}) }, transportOptions(controls)));
      for (const item of page.Contents ?? []) {
        if (typeof item.Key !== 'string' || !item.Key.startsWith(key) || item.Key.includes('\0')) throw new FsError('EIO');
        contents.push(item);
      }
      for (const item of page.CommonPrefixes ?? []) {
        if (typeof item.Prefix !== 'string' || !item.Prefix.startsWith(key) || !item.Prefix.endsWith('/') || item.Prefix === key) throw new FsError('EIO');
        prefixes.push(item.Prefix);
      }
      if (contents.length + prefixes.length > (options.maxListEntries ?? Infinity)) throw new FsError('EFBIG');
      if (onlyOne || !page.IsTruncated) break;
      token = page.NextContinuationToken;
      if (!token || seen.has(token)) throw new FsError('EIO');
      seen.add(token);
    } while (token);
    return { contents, prefixes };
  };
  const lookup = async (key: string, controls: FsOptions): Promise<{ key: string; type: Node['type']; metadata: S3HeadOutput; implicit?: boolean }> => {
    const file = await head(key, controls);
    if (file) return { key, type: 'file', metadata: file };
    const directory = key + '/', marker = await head(directory, controls);
    if (marker) return { key: directory, type: 'directory', metadata: marker };
    const children = await listing(directory, controls, '/', true);
    if (children.contents.length || children.prefixes.length) return { key: directory, type: 'directory', metadata: {}, implicit: true };
    throw new FsError('ENOENT');
  };
  const stat = (node: Node, metadata = node.metadata): FuseStat => {
    const size = node.type === 'directory' ? 0 : metadata.ContentLength;
    if (!Number.isSafeInteger(size) || size! < 0) throw new FsError('EIO');
    const permissions = Number(metadata.Metadata?.['virtual-bash-mode'] ?? (node.type === 'directory' ? 0o755 : 0o644));
    if (!Number.isInteger(permissions) || permissions < 0 || permissions > 0o7777) throw new FsError('EIO');
    const timestamp = (value: number) => {
      if (!Number.isFinite(value)) throw new FsError('EIO');
      return BigInt(Math.trunc(value)) * 1000000n + BigInt(Math.round(value % 1 * 1000000));
    };
    let revision: FuseRevision | undefined;
    if (metadata.ETag) {
      revision = metadataRevisions.get(node);
      if (!revision || revisions.get(revision)?.key !== node.key || revisions.get(revision)?.etag !== metadata.ETag) {
        revision = Object.freeze({}) as FuseRevision; revisions.set(revision, { key: node.key, etag: metadata.ETag }); metadataRevisions.set(node, revision);
      }
    }
    const modified = metadata.LastModified?.getTime() ?? 0;
    return { type: node.type, size: BigInt(size!), identityDomain: domain, dev: 0n, permissions: false,
      ...(node.implicit ? { implicitDirectory: true } : {}),
      snapshotRmdir: node.type === 'directory' && !options.readOnly,
      conditionalRemoval: node === rootNode && !options.readOnly && client.capabilities?.conditionalDelete === true,
      treeRemoval: false, treeCleanup: false, anonymousFiles: false,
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
    node.references++;
    return { ino: node.token, attr: stat(node) };
  };
  const body = async (node: Node, controls: FsOptions): Promise<{ source: ByteSource; metadata: S3HeadOutput }> => {
    if (!node.linked) throw new FsError('ENOENT');
    const output = client.capabilities?.streamingRead && client.getObjectStream
      ? await request(controls, () => client.getObjectStream!({ Bucket: bucket, Key: node.key, ...(node.metadata.ETag ? { IfMatch: node.metadata.ETag } : {}) }, transportOptions(controls)))
      : await request(controls, () => client.getObject({ Bucket: bucket, Key: node.key }, transportOptions(controls)));
    const raw = output.Body;
    let source: ByteSource;
    if (raw instanceof Uint8Array) source = toByteSource(raw);
    else if (raw && Symbol.asyncIterator in raw) source = raw;
    else if (raw && 'transformToByteArray' in raw) source = toByteSource(await raw.transformToByteArray());
    else throw new FsError('EIO');
    if (node.metadata.ETag && output.ETag !== node.metadata.ETag || controls.signal?.aborted) {
      await source[Symbol.asyncIterator]().return?.();
      controls.signal?.throwIfAborted();
      throw new FsError('EAGAIN');
    }
    return { source, metadata: output };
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
  const queued = <Value>(held: Handle, operation: () => Promise<Value>) => {
    const result = held.queue.then(operation); held.queue = result.then(() => {}, () => {}); return result;
  };
  const acquire = async (node: Node, access: Handle['access'], controls: FsOptions, initial?: Uint8Array) => {
    if (node.type !== 'file') throw new FsError('EISDIR');
    if (access !== 'read') writable();
    const opened = initial === undefined ? await body(node, controls) : undefined;
    const held: Handle = { node, access, metadata: opened?.metadata ?? node.metadata, position: 0n, eof: false, dirty: false, pending: new Set(), queue: Promise.resolve() };
    if (access === 'read' && opened) held.iterator = opened.source[Symbol.asyncIterator]();
    else held.data = initial ?? await collectBytes(opened!.source, { ...controls, maxBytes: Math.min(options.maxReadBytes ?? Infinity, maximum) });
    if (controls.signal?.aborted) { await held.iterator?.return?.(); controls.signal.throwIfAborted(); }
    const fh = Object.freeze({}) as FuseFileHandle;
    handles.set(fh, held); node.opens++;
    return fh;
  };
  const detach = (key: string) => { const node = keys.get(key); if (node) { node.linked = false; keys.delete(key); } };
  const remove = async (key: string, directory: boolean, controls: FsOptions, receipt?: FuseRevision) => {
    writable();
    const found = await lookup(key, controls);
    if (found.type !== (directory ? 'directory' : 'file')) throw new FsError(directory ? 'ENOTDIR' : 'EISDIR');
    if (directory) { const children = await listing(found.key, controls); if (children.contents.some(item => item.Key !== found.key) || children.prefixes.length) throw new FsError('ENOTEMPTY'); }
    const match = receipt === undefined ? undefined : revisions.get(receipt);
    if (receipt !== undefined && (!match || match.key !== found.key || match.etag !== found.metadata.ETag)) throw new FsError('EAGAIN');
    if (match && !client.capabilities?.conditionalDelete) throw new FsError('ENOTSUP');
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
        const cleanup = await Promise.allSettled([...handles.values()].map(async held => { await held.iterator?.return?.(); }));
        handles.clear(); directories.clear(); nodes.clear(); keys.clear();
        const failed = cleanup.find(result => result.status === 'rejected'); if (failed?.status === 'rejected') throw failed.reason;
      });
    },
    async lookup(parent, input, controls = {}) { const node = inode(parent), key = childKey(node, name(input)); return run(node, controls, async () => retain(await lookup(key, controls)), undefined, false, entry => { const acquired = nodes.get(entry.ino)!; acquired.references--; retire(acquired); }); },
    async forget(ino, count) { const node = inode(ino); if (!Number.isSafeInteger(count) || count < 0 || count > node.references) throw new FsError('EINVAL'); node.references -= count; retire(node); },
    async getattr(ino, fh, controls = {}) { const node = inode(ino), held = fh === undefined ? undefined : file(ino, fh); return run(node, controls, async () => stat(node, held?.metadata), held); },
    async getpath(ino, controls = {}) { const node = inode(ino); return run(node, controls, async () => {
      if (node.type !== 'directory') throw new FsError('ENOTDIR'); if (!node.linked) throw new FsError('ENOENT');
      const relative = node.key.slice(prefix.length);
      return new BytePath(new TextEncoder().encode('/' + (relative.endsWith('/') ? relative.slice(0, -1) : relative)));
    }); },
    async access(ino, mask, controls = {}) {
      if (controls.synchronization !== undefined && controls.synchronization !== "data" && controls.synchronization !== "all") throw new FsError("EINVAL"); const node = inode(ino); if (!Number.isInteger(mask) || mask < 0 || mask > 7) throw new FsError('EINVAL'); if (mask & 2) writable(); await run(node, controls, async () => {}); },
    async open(ino, controls = {}) {
      unguarded(controls);
        if (controls.synchronization !== undefined && controls.synchronization !== "data" && controls.synchronization !== "all") throw new FsError("EINVAL"); const node = inode(ino), access = controls.access ?? 'read'; if (!['read', 'write', 'readwrite'].includes(access)) throw new FsError('EINVAL'); return run(node, controls, () => acquire(node, access, controls), undefined, false, async fh => { const held = handles.get(fh)!; handles.delete(fh); node.opens--; await held.iterator?.return?.(); retire(node); }); },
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
          { ...(prior?.metadata.Metadata ?? {}), ...(controls.mode === undefined || prior ? {} : { 'virtual-bash-mode': String(controls.mode) }) });
        const entry = retain({ key, type: 'file', metadata }, creation !== 'opened');
        try { return { ...entry, fh: await acquire(nodes.get(entry.ino)!, access, controls, creation === 'opened' ? undefined : new Uint8Array()), creation }; }
        catch (error) { const held = nodes.get(entry.ino)!; held.references--; retire(held); throw error; }
      }, undefined, true);
    },
    async fileInfo(ino, fh, controls = {}) { const held = file(ino, fh); return run(held.node, controls, async () => ({ seekable: held.data !== undefined, appendPosition: held.data !== undefined }), held); },
    async probeRead(ino, fh, controls = {}) { const held = file(ino, fh); return run(held.node, controls, async () => held.eof || held.data !== undefined || held.remainder?.length ? 'ready' as const : 'unknown' as const, held); },
    async seekEnd(ino, fh, controls = {}) { const held = file(ino, fh); return run(held.node, controls, async () => { if (!held.data) throw new FsError('ESPIPE'); return BigInt(held.data.length); }, held); },
    async read(ino, fh, offset, size, controls = {}) {
      const held = file(ino, fh);
      if (held.access === 'write') throw new FsError('EBADF');
      if (typeof offset !== 'bigint' || !Number.isSafeInteger(size) || size < 0) throw new FsError('EINVAL'); fileOffset(offset);
      return run(held.node, controls, () => queued(held, async () => {
        controls.signal?.throwIfAborted();
        if (held.failure) throw held.failure.error;
        if (held.data) return offset >= BigInt(held.data.length) ? new Uint8Array() : held.data.slice(Number(offset), Number(offset) + size);
        if (offset !== held.position) throw new FsError('ESPIPE');
        if (!size) return new Uint8Array();
        const iterator = held.iterator!;
        const reader = readBytes({ [Symbol.asyncIterator]: () => iterator }, controls.signal);
        try {
          while (!held.remainder?.length && !held.eof) { const next = await reader.next(); held.eof = !!next.done; if (!next.done) held.remainder = next.value; }
        } catch (error) {
          // readBytes owns cancellation cleanup, including a late return rejection.
          // Do not return the same producer again when the handle is released.
          delete held.iterator;
          held.failure = { error };
          throw error;
        }
        controls.signal?.throwIfAborted();
        const result = held.remainder?.slice(0, Math.min(size, 65536)) ?? new Uint8Array();
        if (held.remainder) held.remainder = held.remainder.subarray(result.length); held.position += BigInt(result.length);
        if (held.position > BigInt(Math.min(maximum, Number.MAX_SAFE_INTEGER))) throw new FsError('EFBIG');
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
        const data = new Uint8Array(Math.max(held.data!.length, Number(offset) + bytes.length)); data.set(held.data!); data.set(bytes, Number(offset));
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
        const data = new Uint8Array(held.data!.length + bytes.length); data.set(held.data!); data.set(bytes, held.data!.length);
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
          const metadata = { ...(held?.metadata ?? node.metadata).Metadata, ...times };
          if (attributes.size !== undefined && attributes.mtimeNs === undefined) delete metadata['virtual-bash-mtime'];
          let data = held?.data;
          if (!data) {
            if (!node.linked) throw new FsError('ENOENT');
            if (node.type === 'directory' || attributes.size === 0n) data = new Uint8Array();
            else data = await collectBytes((await body(node, controls)).source, { ...controls, maxBytes: Math.min(maximum, options.maxReadBytes ?? Infinity) });
          }
          if (attributes.size !== undefined) { const resized = new Uint8Array(Number(attributes.size)); resized.set(data.subarray(0, resized.length)); data = resized; }
          if (held) { held.data = data; held.metadata = { ...held.metadata, Metadata: metadata, ContentLength: data.length }; held.dirty = true; return stat(node, held.metadata); }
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
    async release(ino, fh) { const held = file(ino, fh); handles.delete(fh); await run(held.node, {}, async () => {
      await Promise.allSettled([...held.pending]);
      try { if (!held.failure) await flush(held, {}); } finally { try { await held.iterator?.return?.(); } finally { held.node.opens--; } }
    }); retire(held.node); },
    async readlink(ino, controls = {}) { inode(ino); controls.signal?.throwIfAborted(); throw new FsError('EINVAL'); },
    async mkdir(parent, input, mode, controls = {}) { writable(); const node = inode(parent), key = childKey(node, name(input));
      if (controls.restoreMode !== undefined || controls.ancestors?.length || controls.ownCleanup || controls.expected !== undefined && controls.expected !== null) throw new FsError('ENOTSUP');
      if (controls.materialize && (!client.capabilities?.conditionalPut || controls.expected !== undefined)) throw new FsError('ENOTSUP');
      if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) throw new FsError('EINVAL');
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
    async unlink(parent, input, controls = {}) { controls = { ...controls }; const node = inode(parent), key = childKey(node, name(input)); if (controls.ancestors?.length || controls.returnReceipt) throw new FsError('ENOTSUP'); await run(node, controls, () => remove(key, false, controls, controls.expected), undefined, true); },
    async rmdir(parent, input, controls = {}) { controls = { ...controls }; const node = inode(parent), key = childKey(node, name(input)); if (controls.ancestors?.length || controls.returnReceipt) throw new FsError('ENOTSUP'); await run(node, controls, () => remove(key, true, controls, controls.expected), undefined, true); },
    async rename(parent, input, destination, target, controls = {}) {
      controls = { ...controls }; writable();
      if (controls.ancestors?.length) throw new FsError('ENOTSUP');
      const node = inode(parent), other = inode(destination), from = childKey(node, name(input)), to = childKey(other, name(target));
      if (!client.capabilities?.conditionalDelete || !client.capabilities?.conditionalCopy || options.allowNonAtomicRename === false) throw new FsError('ENOTSUP');
      return run(node, controls, () => run(other, controls, async () => {
        const source = await lookup(from, controls);
        if (from === to) {
          if (controls.noReplace) throw new FsError('EEXIST');
          return;
        }
        if (source.type === 'directory' && to.startsWith(source.key)) throw new FsError('EINVAL');
        const objects = source.type === 'file' ? [{ Key: source.key, ETag: source.metadata.ETag }] : (await listing(source.key, controls)).contents;
        let existing: Awaited<ReturnType<typeof lookup>> | undefined;
        try { existing = await lookup(to, controls); } catch (error) { if (!(error instanceof FsError) || error.code !== 'ENOENT') throw error; }
        if (existing && controls.noReplace) throw new FsError('EEXIST');
        if (existing && existing.type !== source.type) throw new FsError(existing.type === 'directory' ? 'EISDIR' : 'ENOTDIR');
        if (existing?.type === 'directory' && (await listing(existing.key, controls)).contents.some(item => item.Key !== existing!.key)) throw new FsError('ENOTEMPTY');
        const destinationKey = source.type === 'directory' ? to + '/' : to;
        for (const item of objects) {
          if (!item.Key || !item.ETag) throw new FsError('ENOTSUP');
          const key = destinationKey + item.Key.slice(source.key.length), etag = item.ETag;
          const copy = await request(controls, () => client.copyObject({ Bucket: bucket, Key: key, CopySource: encodeCopySource(bucket, item.Key!), CopySourceIfMatch: etag,
            ...(controls.noReplace ? { IfNoneMatch: '*' as const } : {}) }, transportOptions(controls)));
          await request(controls, () => client.deleteObject({ Bucket: bucket, Key: item.Key!, IfMatch: etag }, transportOptions(controls)));
          const retained = keys.get(item.Key);
          detach(key);
          if (retained) {
            keys.delete(item.Key); retained.key = key;
            const nextEtag = copy.CopyObjectResult?.ETag;
            retained.metadata = { ...retained.metadata, ...(nextEtag ? { ETag: nextEtag } : {}) }; keys.set(key, retained);
            if (nextEtag) for (const held of handles.values()) if (held.node === retained && held.metadata.ETag === etag) held.metadata = { ...held.metadata, ETag: nextEtag };
          }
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
          let length = 0, sourceFailed = false, sourceError: unknown;
          const input: ByteSource = { async *[Symbol.asyncIterator]() {
            try {
              for await (const bytes of readBytes(source, controls.signal)) {
                if (bytes.length > limit - length) throw new FsError('EFBIG');
                for (let offset = 0; offset < bytes.length; offset += 65536) {
                  const chunk = bytes.subarray(offset, offset + 65536); length += chunk.length; yield chunk;
                }
              }
            } catch (error) { sourceFailed = true; sourceError = error; throw error; }
          } };
          let output: unknown;
          try { output = await request(controls, () => client.putObjectStream!({ Bucket: bucket, Key: key, Body: input, Metadata: attributes,
            ...(receipt === null ? { IfNoneMatch: '*' as const } : { IfMatch: receipt.etag }) }, transportOptions(controls))); }
          catch (error) { if (sourceFailed) throw sourceError; throw error; }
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
        const result = await listing(node.key, controls, '/'), children = new Map<string, Node['type']>();
        for (const item of result.contents) { if (item.Key !== node.key) children.set(item.Key!.slice(node.key.length), 'file'); }
        for (const item of result.prefixes) { const child = item.slice(node.key.length, -1); if (!children.has(child)) children.set(child, 'directory'); }
        const entries = [...children].map(([child, type], index) => ({ name: new TextEncoder().encode(child), type, nextOffset: BigInt(index + 1) }));
        for (const entry of entries) name(entry.name);
        const dh = Object.freeze({}) as FuseDirectoryHandle;
        directories.set(dh, { node, entries, pending: new Set() }); node.opens++; return dh;
      }, undefined, false, dh => { directories.delete(dh); node.opens--; retire(node); });
    },
    async readdir(ino, dh, offset, maximum, controls = {}) {
      const node = inode(ino), held = directories.get(dh); if (!held || held.node !== node) throw new FsError('EBADF');
      if (typeof offset !== 'bigint' || offset < 0n || offset > BigInt(held.entries.length) || !Number.isSafeInteger(maximum) || maximum < 0) throw new FsError('EINVAL');
      return run(node, controls, async () => ({ entries: maximum ? held.entries.slice(Number(offset), Number(offset) + maximum).map(entry => ({ ...entry, name: new Uint8Array(entry.name) })) : [],
        eof: maximum > 0 && offset + BigInt(maximum) >= BigInt(held.entries.length) }), held);
    },
    async releasedir(ino, dh) { const node = inode(ino), held = directories.get(dh); if (!held || held.node !== node) throw new FsError('EBADF'); directories.delete(dh);
      await run(node, {}, async () => { await Promise.allSettled([...held.pending]); node.opens--; }); retire(node); },
  };
  registerFuseIdentity(core, ino => ({ domain: core, node: inode(ino) }));
  return core;
}
