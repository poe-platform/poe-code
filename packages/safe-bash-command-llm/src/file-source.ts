import { FsError, resolveFusePath, type FuseFileSystem, type FuseStat, type FuseEntry } from '@poe-code/safe-fs/runtime-core';
import type { LlmInputSource } from './types.js';

function sameFile(actual: FuseStat, expected: FuseStat): void {
  if (expected.revision === undefined || actual.revision === undefined) throw new FsError('ENOTSUP', {message: 'LLM attachment version observation is unavailable'});
  if (actual.type !== 'file' || actual.size !== expected.size || actual.revision !== expected.revision
    || actual.mtimeNs !== expected.mtimeNs || actual.ctimeNs !== expected.ctimeNs) throw new FsError('EBUSY', {message: 'LLM attachment changed'});
}

/** The caller retains entry until acquisition settles; the returned source owns its handle. */
export async function retainedFileSource(fs: FuseFileSystem, entry: FuseEntry, signal: AbortSignal, maxBytes = Infinity): Promise<LlmInputSource> {
  signal.throwIfAborted();
  const expected = entry.attr;
  if (expected.type !== 'file') throw new FsError('EINVAL');
  if (maxBytes !== Infinity && expected.size > BigInt(maxBytes)) throw new FsError('EFBIG', {message: 'LLM attachment input byte limit exceeded'});
  sameFile(expected, expected);
  const fh = await fs.open(entry.ino, {access: 'read', signal});
  let closing: Promise<void> | undefined;
  const dispose = (): Promise<void> => closing ??= fs.release(entry.ino, fh);
  try { signal.throwIfAborted(); sameFile(await fs.getattr(entry.ino, fh, {signal}), expected); }
  catch (error) { try { await dispose(); } catch { /* Preserve acquisition failure. */ } throw error; }
  let consumed = false;
  return {
    dispose,
    bytes: {async *[Symbol.asyncIterator]() {
      if (consumed || closing) throw new FsError('EBADF', {message: 'LLM attachment source is closed'});
      consumed = true;
      let position = 0n;
      while (position < expected.size) {
        signal.throwIfAborted();
        if (closing) throw new FsError('EBADF', {message: 'LLM attachment source is closed'});
        sameFile(await fs.getattr(entry.ino, fh, {signal}), expected);
        const remaining = expected.size - position, length = remaining < 16384n ? Number(remaining) : 16384;
        const bytes = await fs.read(entry.ino, fh, position, length, {signal});
        if (closing) throw new FsError('EBADF', {message: 'LLM attachment source is closed'});
        signal.throwIfAborted();
        if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > length) throw new FsError('EIO', {message: 'Invalid LLM attachment read'});
        sameFile(await fs.getattr(entry.ino, fh, {signal}), expected);
        position += BigInt(bytes.byteLength);
        yield bytes;
      }
      sameFile(await fs.getattr(entry.ino, fh, {signal}), expected);
    }}
  };
}

export async function fileSource({fs, path, signal, maxBytes = Infinity, expectedStat}: {fs: FuseFileSystem; path: string; signal: AbortSignal; maxBytes?: number; expectedStat?: FuseStat}): Promise<LlmInputSource> {
  const entry = await resolveFusePath(fs, path, {signal});
  let failed = false;
  let source: LlmInputSource | undefined;
  try {
    if (expectedStat) sameFile(entry.attr, expectedStat);
    return source = await retainedFileSource(fs, entry, signal, maxBytes);
  } catch (error) { failed = true; throw error; }
  finally { await entry.forget().catch(async error => {
    if (!failed) {await source?.dispose().catch(() => {}); throw error;}
  }); }
}
