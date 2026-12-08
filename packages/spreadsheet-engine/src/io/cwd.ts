import type { FuseFileSystem } from "@poe-code/safe-fs/core";
import { resolveFusePath } from "@poe-code/safe-fs/runtime-core";

export type WorkingDirectoryFileSystem = FuseFileSystem;

/** Prefer PWD only while two retained directory tokens prove the alias. */
export async function resolveVfsCwd(cwd: string, pwd: string | undefined,
  filesystem: WorkingDirectoryFileSystem, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (!cwd.startsWith("/") || cwd.includes("\0")) throw new TypeError("ssconvert cwd must be an absolute VFS path");
  if (!pwd?.startsWith("/") || pwd.includes("\0") || pwd === cwd) return cwd;
  try {
    const actual = await resolveFusePath(filesystem, cwd, { signal });
    try {
      const alias = await resolveFusePath(filesystem, pwd, { signal });
      try { return actual.attr.type === "directory" && alias.attr.type === "directory" && actual.ino === alias.ino ? pwd : cwd; }
      finally { await alias.forget(); }
    } finally { await actual.forget(); }
  } catch { signal.throwIfAborted(); return cwd; }
}
