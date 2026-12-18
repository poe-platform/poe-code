import { PagedStorage, type PagedStorageContext } from "@poe-code/safe-fs/storage";
import type { MediaProbeSource } from "@poe-code/mp4-ast";
import type { CommandContext } from "safe-bash-contracts/command";
import { readBytes } from "safe-bash-contracts/io";
import { readFuseFileStream } from "@poe-code/safe-fs/runtime-core";
import { yieldTurn } from "safe-bash-contracts/yield";
import { isNetworkInput, resolveInputPath } from "./input-path.js";

export async function openProbeStream(context: CommandContext, path?: string): Promise<AsyncIterable<Uint8Array> | undefined> {
  context.signal.throwIfAborted();
  if (path === undefined) return readBytes(context.stdin, context.signal);
  if (isNetworkInput(path)) return readBytes(readNetworkInput(context, path), context.signal);
  const input = resolveInputPath(context.cwd, path);
  path = input.path;
  return readFuseFileStream(context.fs, path, { ...input, signal: context.signal, chunkSize: 256 * 1024 });
}

/** Network access belongs to the host capability; redirects never bypass its policy. */
async function* readNetworkInput(context: CommandContext, path: string): AsyncIterable<Uint8Array> {
  const url = new URL(path);
  if (url.username || url.password) throw new Error("Media URLs must not contain credentials");
  const fetch = context.capabilities?.fetch;
  if (!fetch) throw new Error("Network media loading is not configured");
  context.signal.throwIfAborted();
  const response = await fetch(path, { signal: context.signal, redirect: "manual" });
  if (!response.ok || response.redirected) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Media URL returned HTTP ${response.status}${response.redirected ? " after an unsupported redirect" : ""}`);
  }
  if (!response.body) throw new Error("Media URL returned no body");
  const reader = response.body.getReader();
  const abort = () => { void reader.cancel(context.signal.reason).catch(() => {}); };
  context.signal.addEventListener("abort", abort, { once: true });
  try {
    while (true) {
      context.signal.throwIfAborted();
      const chunk = await reader.read();
      context.signal.throwIfAborted();
      if (chunk.done) return;
      yield chunk.value;
    }
  } finally {
    context.signal.removeEventListener("abort", abort);
    try { await reader.cancel(); } finally { reader.releaseLock(); }
  }
}

/** Retain only the signature and the current borrowed chunk; replay every byte once. */
export async function sniffMediaStream(source: AsyncIterable<Uint8Array>, signal: AbortSignal, account: (total: number) => void) {
  const iterator = source[Symbol.asyncIterator](), prefix = new Uint8Array(12);
  let size = 0, total = 0, ended = false;
  let remainder: Uint8Array = new Uint8Array(0);
  try {
    while (size < prefix.length) {
      signal.throwIfAborted();
      const next = await iterator.next();
      signal.throwIfAborted();
      if (next.done) { ended = true; break; }
      total += next.value.length; account(total);
      const take = Math.min(prefix.length - size, next.value.length);
      prefix.set(next.value.subarray(0, take), size); size += take;
      remainder = next.value.subarray(take);
    }
  } catch (error) {
    try { await iterator.return?.(); } catch { /* Preserve admission failure. */ }
    throw error;
  }
  async function close() {
    if (ended) return;
    ended = true;
    await iterator.return?.();
  }
  async function* replay() {
    let failed = false;
    try {
      signal.throwIfAborted();
      if (size) yield prefix.subarray(0, size);
      if (remainder.length) yield remainder;
      remainder = new Uint8Array(0);
      while (!ended) {
        signal.throwIfAborted();
        const next = await iterator.next();
        signal.throwIfAborted();
        if (next.done) { ended = true; break; }
        total += next.value.length; account(total);
        yield next.value;
      }
    } catch (error) { failed = true; throw error; }
    finally {
      if (failed) { try { await close(); } catch { /* Preserve the primary failure. */ } }
      else await close();
    }
  }
  return { prefix: prefix.subarray(0, size), stream: replay(), close };
}

/** Replay through the caller's backing, so strict and fallback probes see one admitted input. */
export async function withStagedProbeSource<T>(context: PagedStorageContext, input: AsyncIterable<Uint8Array>, probe: (source: MediaProbeSource) => Promise<T>, retain?: (close: () => Promise<void>) => void): Promise<T> {
  const storage = new PagedStorage(context);
  retain?.(storage.close.bind(storage));
  let start: number | undefined;
  let size = 0, steps = 0, failed = true;
  try {
    for await (const chunk of input) {
      context.signal.throwIfAborted();
      size += chunk.length;
      start ??= storage.allocate(0);
      await storage.append(chunk);
      if (++steps % 256 === 0) await yieldTurn(context.signal);
    }
    context.signal.throwIfAborted();
    start ??= storage.allocate(0);
    const base = start;
    const result = await probe({ size, read: (offset, length) => storage.read(base + offset, length) });
    context.signal.throwIfAborted();
    failed = false;
    return result;
  } finally {
    if (!retain) {
      if (failed) { try { await storage.close(); } catch { /* Preserve the primary failure. */ } }
      else await storage.close();
    }
  }
}
