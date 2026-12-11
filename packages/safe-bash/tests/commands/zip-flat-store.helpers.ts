import { FsError, normalizePath, type FuseFileSystem, type FuseInode, type FuseFileHandle, type FuseDirectoryHandle, type FuseRevision, type FuseStat, type FsOptions } from "@poe-code/safe-fs/core";

/** Bounded immutable-blob host with native retained handles and implicit directories. */
export function flatStore() {
  type Row = { bytes: Uint8Array; ino: FuseInode; version: FuseRevision; time: bigint };
  const rows = new Map<string, Row>();
  const objects = new Map<FuseInode, Row | string>();
  const directories = new Map<string, FuseInode>();
  const handles = new Map<FuseFileHandle, { ino: FuseInode; row: Row }>();
  const directoryHandles = new Map<FuseDirectoryHandle, { ino: FuseInode; names: string[] }>();
  const references = new Map<FuseInode, number>();
  let generation = 0, publications = 0, closed = false;
  let beforeCommit: (() => void | Promise<void>) | undefined;
  const path = (input: string) => normalizePath(input);
  const missing = (): never => { throw new FsError("ENOENT"); };
  const check = (options?: FsOptions) => { options?.signal?.throwIfAborted(); if (closed) throw new FsError("EBADF"); };
  const directory = (input: string) => input === "/" || [...rows.keys()].some(key => key.startsWith(input + "/"));
  const inode = (key: string): FuseInode => {
    const row = rows.get(key);
    if (row) return row.ino;
    if (!directory(key)) missing();
    let ino = directories.get(key);
    if (!ino) { ino = {} as FuseInode; directories.set(key, ino); objects.set(ino, key); }
    return ino;
  };
  const root = inode("/");
  const attr = (object: Row | string): FuseStat => {
    const file = typeof object !== "string";
    const time = file ? object.time : 1700000000000000000n;
    return { type: file ? "file" : "directory", size: file ? BigInt(object.bytes.length) : 0n,
      nlink: 1n, mode: file ? 0o100644 : 0o40755, mtimeNs: time, atimeNs: time, ctimeNs: time,
      permissions: false, ...(file ? { revision: object.version } : { atomicPublication: true, implicitDirectory: object !== "/" }) };
  };
  const retain = (ino: FuseInode) => { references.set(ino, (references.get(ino) ?? 0) + 1); return { ino, attr: attr(objects.get(ino) ?? missing()) }; };
  const child = (parent: FuseInode, name: Uint8Array) => {
    const value = objects.get(parent);
    if (typeof value !== "string") throw new FsError("ENOTDIR");
    const part = new TextDecoder("utf-8", { fatal: true }).decode(name);
    if (!part || part.includes("/") || part === "." || part === "..") throw new FsError("EINVAL");
    return path(value + "/" + part);
  };
  const write = (input: string, bytes: Uint8Array) => {
    const key = path(input);
    if (bytes.length > 1048576 || rows.size >= 64 && !rows.has(key)) throw new FsError("ENOSPC");
    const row: Row = { bytes: Uint8Array.from(bytes), ino: {} as FuseInode, version: {} as FuseRevision,
      time: 1700000000000000000n + BigInt(++generation) * 2000000000n };
    rows.set(key, row); objects.set(row.ino, row);
  };
  const read = (input: string) => Uint8Array.from((rows.get(path(input)) ?? missing()).bytes);
  const remove = (input: string) => { if (!rows.delete(path(input))) missing(); };
  const fs: FuseFileSystem = {
    root,
    async destroy() { closed = true; handles.clear(); directoryHandles.clear(); references.clear(); },
    async lookup(parent, name, options) { check(options); return retain(inode(child(parent, name))); },
    async forget(ino, count) {
      check(); const current = references.get(ino) ?? 0;
      if (count > current) throw new FsError("EBADF");
      references.set(ino, current - count);
    },
    async access(ino, _mask, options) { check(options); if (!objects.has(ino)) missing(); },
    async getattr(ino, fh, options) {
      check(options);
      if (fh !== undefined) {
        const held = handles.get(fh);
        if (!held || held.ino !== ino) throw new FsError("EBADF");
        if (options?.expected !== undefined && options.expected !== held.row.version) throw new FsError("EAGAIN");
        return attr(held.row);
      }
      const attributes = attr(objects.get(ino) ?? missing());
      if (options?.expected !== undefined && options.expected !== attributes.revision) throw new FsError("EAGAIN");
      return attributes;
    },
    async open(ino, options) {
      check(options);
      if (options?.access !== undefined && options.access !== "read") throw new FsError("ENOTSUP");
      const row = objects.get(ino) ?? missing();
      if (typeof row === "string") throw new FsError("EISDIR");
      const fh = {} as FuseFileHandle; handles.set(fh, { ino, row }); return fh;
    },
    async fileInfo(ino, fh, options) { check(options); if (handles.get(fh)?.ino !== ino) throw new FsError("EBADF"); return { seekable: true }; },
    async read(ino, fh, offset, size, options) {
      check(options); const held = handles.get(fh);
      if (!held || held.ino !== ino) throw new FsError("EBADF");
      if (offset < 0n || offset > BigInt(Number.MAX_SAFE_INTEGER)) throw new FsError("EINVAL");
      return held.row.bytes.slice(Number(offset), Number(offset) + size);
    },
    async release(ino, fh) { check(); if (handles.get(fh)?.ino !== ino) throw new FsError("EBADF"); handles.delete(fh); },
    async readlink() { throw new FsError("ENOTSUP"); },
    async opendir(ino, options) {
      check(options); const parent = objects.get(ino);
      if (typeof parent !== "string") throw new FsError("ENOTDIR");
      const prefix = parent === "/" ? "/" : parent + "/";
      const names = new Set<string>();
      for (const key of rows.keys()) if (key.startsWith(prefix)) names.add(key.slice(prefix.length).split("/")[0]!);
      const dh = {} as FuseDirectoryHandle; directoryHandles.set(dh, { ino, names: [...names].sort() }); return dh;
    },
    async readdir(ino, dh, offset, maximum, options) {
      check(options); const held = directoryHandles.get(dh);
      if (!held || held.ino !== ino) throw new FsError("EBADF");
      const index = Number(offset);
      const entries = held.names.slice(index, index + maximum).map((name, position) => {
        const encoded = new TextEncoder().encode(name);
        return { name: encoded, type: attr(objects.get(inode(child(ino, encoded)))!).type, nextOffset: BigInt(index + position + 1) };
      });
      return { entries, eof: index + entries.length >= held.names.length };
    },
    async releasedir(ino, dh) { check(); if (directoryHandles.get(dh)?.ino !== ino) throw new FsError("EBADF"); directoryHandles.delete(dh); },
    async publish(parent, name, source, options) {
      check(options); publications++;
      const key = child(parent, name), chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of source) {
        check(options);
        if (chunk.length > Math.min(options.maxBytes ?? 1048576, 1048576) - size) throw new FsError("EFBIG");
        size += chunk.length; chunks.push(Uint8Array.from(chunk));
      }
      await beforeCommit?.(); check(options);
      for (const binding of options.ancestors ?? []) if (inode(child(binding.parent, binding.name)) !== binding.ino) throw new FsError("EAGAIN");
      const current = rows.get(key);
      if (options.expected === null ? current !== undefined : current?.version !== options.expected) throw new FsError("EAGAIN");
      const bytes = new Uint8Array(size); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      write(key, bytes); return retain(inode(key));
    },
  };
  return { fs, write, read, remove, rows, get publications() { return publications; },
    set beforeCommit(hook: (() => void | Promise<void>) | undefined) { beforeCommit = hook; },
    alias(input: string, target: string) { rows.set(path(input), rows.get(path(target)) ?? missing()); } };
}
