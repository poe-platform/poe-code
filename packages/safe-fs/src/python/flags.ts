import { FsError } from "../contracts/errors.js";
import type { OpenFuseFileOptions } from "../fs/fuse-runtime.js";

/** Emscripten's pinned musl flag ABI, not the host operating system's flags. */
export function translatePythonOpenFlags(flags: number, mode = 0o666): OpenFuseFileOptions & { readonly anonymous?: boolean } {
  if (!Number.isSafeInteger(flags) || flags < 0 || flags > 0x7fffffff || (flags & 3) === 3) throw new FsError("EINVAL", { syscall: "open" });
  const exclusive = (flags & (64 | 128)) === (64 | 128);
  const anonymous = (flags & 0x410000) === 0x410000;
  if (anonymous && ((flags & 3) === 0 || (flags & (64 | 512)) !== 0)) throw new FsError("EINVAL", { syscall: "open" });
  // CLOEXEC and LARGEFILE do not alter the lifetime or numeric range of a virtual descriptor.
  const supported = 3 | 64 | 128 | 512 | 1024 | 32768 | 131072 | 524288 | (anonymous ? 0x410000 : 0);
  if ((flags & ~supported) !== 0) throw new FsError("ENOTSUP", { syscall: "open" });
  return { ...(anonymous ? { anonymous: true, noFollow: Boolean(flags & 131072) } : flags & 131072 ? { noFollow: true } : {}), access: (flags & 3) === 0 ? "read" : (flags & 3) === 1 ? "write" : "readwrite",
    flag: (flags & 64) !== 0 ? exclusive ? "wx" : (flags & 512) !== 0 ? "w" : "a" : "r", mode };
}
