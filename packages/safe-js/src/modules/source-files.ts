import {openHostSourceFileSystem} from "#safe-js-platform";
import {FsError, resolveFusePath, type FsOptions, type FuseFileSystem, type FuseInode, type ResolvedFusePath} from "@poe-platform/safe-fs/core";

import {awaitWithSignal} from "../interp/cancel.js";
import path from "./paths.js";
import type {SourceResolver} from "./source-graph.js";

/** Explicit filesystem grant. Dispose after the last execution using this resolver.
 * No package lookup, extension search, or URL loading. */
export function createRootedSourceResolver(root: string, adapter?: FuseFileSystem, {signal}: FsOptions = {}): ReturnType<typeof createSourceResolver> {
  const creation = createSourceResolver(root, adapter, signal);
  return awaitWithSignal(creation, signal).catch(error => {
    // Cancellation can win before a noncooperative backend finishes setup.
    // Its eventual grant remains owned here and must never escape unretired.
    void creation.then(resolver => resolver.dispose(), () => undefined).catch(() => undefined);
    throw error;
  });
}

async function createSourceResolver(root: string, adapter?: FuseFileSystem, signal?: AbortSignal): Promise<SourceResolver & {
  entryId(filename?: string, options?: {signal?: AbortSignal}): Promise<string>;
  dispose(): Promise<void>;
}> {
  signal?.throwIfAborted();
  const options = signal === undefined ? {} : {signal};
  const owned = adapter === undefined ? await openHostSourceFileSystem(options) : undefined;
  const fuse = owned ?? adapter!;
  const grantedPath = path.isAbsolute(root) ? root : `${adapter === undefined ? path.resolve(".") : ""}/${root}`;
  const granted = path.resolve(grantedPath);
  let acquired: ResolvedFusePath | undefined;
  let directory: string;
  try {
    signal?.throwIfAborted();
    acquired = await resolveFusePath(fuse, grantedPath, options);
    if (acquired.attr.type !== "directory") throw new TypeError("Source module root must be a directory.");
    directory = sourcePath(acquired);
    signal?.throwIfAborted();
  } catch (error) {
    try {await acquired?.forget();} catch { /* Preserve the authorization error. */ }
    try {await owned?.destroy();} catch { /* Preserve the authorization error. */ }
    throw error;
  }
  const grant = acquired;
  let closed = false;
  let disposal: Promise<void> | undefined;
  const pending = new Set<Promise<unknown>>();
  const contains = (filename: string) => {
    const relative = path.relative(directory,filename);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  const resolveSource: SourceResolver = async (specifier,referrer,{signal,attributes}) => {
    signal?.throwIfAborted();
    if ((!specifier.startsWith("./") && !specifier.startsWith("../")) || !path.isAbsolute(referrer)) return undefined;
    const relative = path.relative(granted,referrer);
    // Canonical IDs take precedence wherever the original grant alias overlaps.
    let canonicalReferrer = referrer;
    if (!contains(referrer) &&
        relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
      canonicalReferrer = path.resolve(directory,relative);
    if (!contains(canonicalReferrer)) return undefined;
    const parent = path.relative(directory, path.dirname(canonicalReferrer));
    const candidate = parent ? `${parent}/${specifier}` : specifier;
    if (!contains(path.resolve(directory, candidate))) return undefined;
    try {
      const source = await readFuseSource(fuse, grant.ino, directory, candidate, signal);
      return source !== undefined && attributes?.some(([key, value]) => key === "type" && value === "text")
        ? {...source, id: JSON.stringify([source.id, "text"]), type: "text"} : source;
    } catch (error) {
      signal?.throwIfAborted();
      if (error !== null && typeof error === "object" && "code" in error &&
          ["ENOENT","ENOTDIR","ELOOP"].includes(String(error.code))) return undefined;
      throw error;
    }
  };
  const resolver: SourceResolver = (specifier, referrer, options) => {
    if (closed) return Promise.reject(new TypeError("Source resolver is disposed."));
    const result = Promise.resolve().then(() => resolveSource(specifier, referrer, options));
    pending.add(result);
    void result.then(() => pending.delete(result), () => pending.delete(result));
    return awaitWithSignal(result, options.signal);
  };
  const resolveEntry = async (filename?: string, signal?: AbortSignal): Promise<string> => {
    signal?.throwIfAborted();
    if (filename === undefined) return path.join(directory,"<entry>");
    let candidate = filename;
    if (path.isAbsolute(filename)) {
      const prefix = [directory, granted].find(label => label === "/" || filename === label || filename.startsWith(`${label}/`));
      if (prefix === undefined) throw new TypeError("Source entry must be inside its granted root.");
      candidate = filename.slice(prefix === "/" ? 1 : prefix.length + 1) || ".";
    }
    if (!contains(path.resolve(directory, candidate))) throw new TypeError("Source entry must be inside its granted root.");
    let entry: ResolvedFusePath;
    try {
      entry = await resolveFusePath(fuse, candidate, {...(signal === undefined ? {} : {signal}), root: grant.ino});
    } catch (error) {
      signal?.throwIfAborted();
      if (error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT") return path.resolve(directory, candidate);
      throw error;
    }
    let failed = false;
    try {
      signal?.throwIfAborted();
      return path.join(directory, sourcePath(entry).slice(1));
    } catch (error) {failed = true; throw error;}
    finally {await Promise.resolve().then(() => entry.forget()).catch(error => {if (!failed) throw error;});}
  };
  return Object.assign(resolver, {
    dispose(): Promise<void> {
      closed = true;
      return disposal ??= Promise.allSettled([...pending]).then(async () => {
        let failed = false;
        try {await grant.forget();} catch (error) {failed = true; throw error;}
        finally {await Promise.resolve().then(() => owned?.destroy()).catch(error => {if (!failed) throw error;});}
      });
    },
    entryId(filename?: string, {signal}: {signal?: AbortSignal} = {}): Promise<string> {
      if (closed) return Promise.reject(new TypeError("Source resolver is disposed."));
      const result = Promise.resolve().then(() => resolveEntry(filename, signal));
      pending.add(result);
      void result.then(() => pending.delete(result), () => pending.delete(result));
      return awaitWithSignal(result, signal);
    }
  });
}

async function readFuseSource(
  fs: FuseFileSystem,
  grant: FuseInode,
  directory: string,
  candidate: string,
  signal?: AbortSignal
) {
  const options = signal === undefined ? {} : {signal};
  const entry = await resolveFusePath(fs, candidate, {...options, root: grant});
  let failed = false;
  try {
    if (entry.attr.type !== "file") return undefined;
    const id = path.join(directory, sourcePath(entry).slice(1));
    const fh = await fs.open(entry.ino, {access: "read", ...options});
    try {
      signal?.throwIfAborted();
      const actual = await fs.getattr(entry.ino, fh, options);
      signal?.throwIfAborted();
      if (actual.type !== "file") return undefined;
      const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
      const chunks: string[] = [];
      let position = 0n;
      for (;;) {
        signal?.throwIfAborted();
        const chunk = await fs.read(entry.ino, fh, position, 64 * 1024, options);
        signal?.throwIfAborted();
        if (!(chunk instanceof Uint8Array) || chunk.byteLength > 64 * 1024)
          throw new FsError("EIO", {syscall: "read"});
        if (chunk.byteLength === 0) break;
        chunks.push(decoder.decode(chunk, {stream: true}));
        position += BigInt(chunk.byteLength);
      }
      chunks.push(decoder.decode());
      return {id, source: chunks.join(""), ...(id.endsWith(".json") ? {type: "json" as const} : {})};
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      await Promise.resolve().then(() => fs.release(entry.ino, fh)).catch(error => {if (!failed) throw error;});
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await Promise.resolve().then(() => entry.forget()).catch(error => {if (!failed) throw error;});
  }
}

function sourcePath(entry: ResolvedFusePath): string {
  return new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(entry.canonicalPath.bytes());
}
