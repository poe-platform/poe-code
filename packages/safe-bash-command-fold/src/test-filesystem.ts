import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath, writeFuseFile, type FuseFileHandle, type FuseInode } from "@poe-code/safe-fs/runtime-core";
import type { ByteSource } from "safe-bash-contracts/io";

export async function nativeSource(paths: readonly string[], source: (path: string, options: { signal: AbortSignal; maxBytes: number }) => ByteSource) {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, '/vfs');
  for (const path of paths) {
    await mkdirFusePath(memory, path.slice(0, path.lastIndexOf('/')) || '/', { recursive: true });
    await writeFuseFile(memory, path, new Uint8Array());
  }
  const core = memory;
  const names = new Map<FuseInode, string>([[core.root, '']]);
  const streams = new Map<FuseFileHandle, AsyncIterator<Uint8Array>>();
  const pending = new Map<FuseFileHandle, Uint8Array>();
  const lookup = core.lookup.bind(core), release = core.release.bind(core), read = core.read.bind(core);
  core.lookup = async (...args) => {
    const entry = await lookup(...args);
    names.set(entry.ino, names.get(args[0])! + '/' + new TextDecoder().decode(args[1]));
    return entry;
  };
  core.read = async (ino, fh, position, size, options) => {
    if ((await core.getattr(ino, fh, options)).type === "directory") return read(ino, fh, position, size, options);
    let iterator = streams.get(fh);
    if (!iterator) { iterator = source(names.get(ino)!, { signal: options!.signal!, maxBytes: size })[Symbol.asyncIterator](); streams.set(fh, iterator); }
    let bytes = pending.get(fh);
    while (!bytes || !Reflect.apply(length, bytes, [])) {
      const result = await iterator.next();
      if (result.done) return new Uint8Array();
      bytes = result.value;
    }
    const count = Reflect.apply(length, bytes, []) as number;
    if (count <= size) { pending.delete(fh); return bytes; }
    pending.set(fh, Uint8Array.prototype.subarray.call(bytes, size));
    return Uint8Array.prototype.subarray.call(bytes, 0, size);
  };
  core.release = async (ino, fh) => {
    try { await streams.get(fh)?.return?.(); }
    finally { streams.delete(fh); pending.delete(fh); await release(ino, fh); }
  };
  return core;
}
const length = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'byteLength')!.get!;
