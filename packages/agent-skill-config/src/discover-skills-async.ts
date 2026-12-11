import { FsError, isFsError, toFsError, resolveFusePath, readFuseDirectory, posixPath as path } from "@poe-platform/safe-fs/runtime-core";
import type { FuseEntry, FuseFileHandle, FuseFileSystem, FuseInode, ResolvedFusePath } from "@poe-platform/safe-fs/runtime-core";
import { hasOwnErrorCode } from "./error-codes.js";
import type { SkillRuntimeOptions } from "./resolve-skill-reference-async.js";

export interface DiscoveredSkill {
  name: string;
  file: string;
  content: string;
}

/** Load user and .system SKILL.md files exclusively through the supplied capability. */
export async function discoverSkillsAsync(
  directories: readonly string[],
  options: SkillRuntimeOptions
): Promise<DiscoveredSkill[]> {
  const fs = options.fs;
  const signal = options.signal;
  const skills: DiscoveredSkill[] = [];
  const seen = new Set<string>();
  for (const directory of directories) {
    const directoryRoot = path.resolve(options.cwd, directory);
    for (const root of [directoryRoot, path.join(directoryRoot, ".system")]) {
      signal?.throwIfAborted();
      let retainedRoot: ResolvedFusePath | undefined;
      let rootFailed = false;
      try {
        let names: string[];
        try {
          retainedRoot = await resolveFusePath(fs, root, { signal, followFinal: false });
          if (retainedRoot.attr.type === "symlink") throw new Error(`Skill directory must not be a symbolic link: ${root}`);
          names = (await readFuseDirectory(fs, "/", { root: retainedRoot.ino, signal }))
            .map(entry => new TextDecoder().decode(entry.name));
        } catch (error) {
          if (hasOwnErrorCode(error, "ENOENT")) continue;
          throw error;
        }
        for (const name of names.sort()) {
          signal?.throwIfAborted();
          const folder = path.join(root, name);
          const child = await lookupSkillEntry(fs, retainedRoot.ino, name, folder, signal);
          let childFailed = false;
          try {
            signal?.throwIfAborted();
            if (child.attr.type !== "directory") continue;
            const file = path.join(folder, "SKILL.md");
            if (seen.has(file)) continue;
            let entry: FuseEntry | undefined;
            let fileFailed = false;
            try {
              entry = await lookupSkillEntry(fs, child.ino, "SKILL.md", file, signal);
              signal?.throwIfAborted();
              if (entry.attr.type !== "file") throw new Error(`Skill file must be a regular file: ${file}`);
              const content = await readSkillFile(fs, entry.ino, file, signal);
              signal?.throwIfAborted();
              skills.push({ name, file, content });
              seen.add(file);
            } catch (error) {
              fileFailed = true;
              if (hasOwnErrorCode(error, "ENOENT")) continue;
              throw error;
            } finally {
              await finishCleanup(() => entry ? fs.forget(entry.ino, 1) : undefined, fileFailed);
            }
          } catch (error) { childFailed = true; throw error; }
          finally {
            await finishCleanup(() => fs.forget(child.ino, 1), childFailed);
          }
        }
      } catch (error) { rootFailed = true; throw error; }
      finally {
        await finishCleanup(() => retainedRoot?.forget(), rootFailed);
        if (!rootFailed) signal?.throwIfAborted();
      }
    }
  }
  return skills;
}

async function lookupSkillEntry(
  fs: FuseFileSystem, parent: FuseInode, name: string, file: string, signal?: AbortSignal
): Promise<FuseEntry> {
  try {
    const lookup = fs.lookup;
    signal?.throwIfAborted();
    return await lookup.call(fs, parent, new TextEncoder().encode(name), signal === undefined ? {} : { signal });
  } catch (error) {
    if (isFsError(error)) {
      signal?.throwIfAborted();
      if (error.path === undefined) {
        const annotated = toFsError(error, { path: file });
        annotated.message = `${error.message} '${file}'`;
        throw annotated;
      }
    }
    throw error;
  }
}

const arrayType = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)!.get!;
const byteLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), "byteLength")!.get!;

/** Read the admitted inode, keeping snapshot and bounded whole-file semantics. */
async function readSkillFile(fs: FuseFileSystem, ino: FuseInode, file: string, signal?: AbortSignal): Promise<string> {
  const controls = signal === undefined ? {} : { signal };
  let fh: FuseFileHandle | undefined;
  let failed = false;
  try {
    signal?.throwIfAborted();
    const openSnapshot = fs.openSnapshot;
    signal?.throwIfAborted();
    if (openSnapshot) {
      try { fh = await openSnapshot.call(fs, ino, controls); }
      catch (error) {
        if (!isFsError(error, "ENOTSUP")) throw error;
        signal?.throwIfAborted();
      }
    }
    if (fh === undefined) {
      const open = fs.open;
      signal?.throwIfAborted();
      fh = await open.call(fs, ino, { access: "read", ...controls });
    }
    signal?.throwIfAborted();
    const getattr = fs.getattr;
    signal?.throwIfAborted();
    const attr = await getattr.call(fs, ino, fh, controls);
    signal?.throwIfAborted();
    let info;
    try {
      const fileInfo = fs.fileInfo;
      signal?.throwIfAborted();
      info = await fileInfo?.call(fs, ino, fh, controls);
    } catch (error) {
      signal?.throwIfAborted();
      if (!isFsError(error, "ENOTSUP")) throw error;
    }
    signal?.throwIfAborted();
    const bounded = attr.type === "file" && (info?.seekable === true || info?.wholeFile === true);
    const decoder = new TextDecoder();
    let content = "", offset = 0n;
    while (offset < BigInt(Number.MAX_SAFE_INTEGER)) {
      signal?.throwIfAborted();
      const size = Math.min(bounded ? 65536 : 1, Number(BigInt(Number.MAX_SAFE_INTEGER) - offset));
      const read = fs.read;
      signal?.throwIfAborted();
      const bytes = await read.call(fs, ino, fh, offset, size, controls);
      signal?.throwIfAborted();
      if (arrayType.call(bytes) !== "Uint8Array") throw new FsError("EIO", { syscall: "read" });
      const length = byteLength.call(bytes) as number;
      if (length > size) throw new FsError("EIO", { syscall: "read" });
      if (!length) break;
      if (!bounded) throw new FsError("EFBIG", { syscall: "readFile", path: file,
        message: "whole-stream input requires a finite maxBytes; use readFuseFileStream for streaming input" });
      content += decoder.decode(bytes, { stream: true });
      offset += BigInt(length);
    }
    return content + decoder.decode();
  } catch (error) { failed = true; throw error; }
  finally {
    await finishCleanup(() => fh === undefined ? undefined : fs.release(ino, fh), failed);
  }
}

async function finishCleanup(cleanup: () => Promise<void> | undefined, failed: boolean): Promise<void> {
  try { await cleanup(); }
  catch (error) { if (!failed) throw error; }
}
