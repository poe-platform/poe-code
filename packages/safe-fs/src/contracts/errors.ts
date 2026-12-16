import { platform } from "#safe-fs-platform";
import type { PlatformErrno } from "#safe-fs-platform";
export type { PlatformErrno } from "#safe-fs-platform";

const descriptions = {
  EACCES: "permission denied",
  EAGAIN: "resource temporarily unavailable",
  EBADF: "bad file descriptor",
  EBUSY: "resource busy or locked",
  ECANCELED: "operation canceled",
  EEXIST: "file already exists",
  EFBIG: "file too large",
  EILSEQ: "invalid or incomplete multibyte or wide character",
  EINTR: "interrupted system call",
  EINVAL: "invalid argument",
  EIO: "input/output error",
  EISDIR: "illegal operation on a directory",
  ELOOP: "too many symbolic links encountered",
  EMFILE: "too many open files",
  EMLINK: "too many links",
  ENAMETOOLONG: "name too long",
  ENFILE: "file table overflow",
  ENOENT: "no such file or directory",
  ENOMEM: "not enough memory",
  ENOSPC: "no space left on device",
  ENOSYS: "function not implemented",
  ENOTDIR: "not a directory",
  ENOTEMPTY: "directory not empty",
  ENOTSUP: "operation not supported",
  EOPNOTSUPP: "operation not supported",
  EPERM: "operation not permitted",
  EPIPE: "broken pipe",
  EROFS: "read-only file system",
  ESPIPE: "illegal seek",
  ESTALE: "stale file handle",
  ETIMEDOUT: "operation timed out",
  EXDEV: "cross-device link not permitted",
} as const;

export type ErrnoCode = keyof typeof descriptions;

export interface FsErrorOptions extends ErrorOptions {
  readonly syscall?: string;
  readonly path?: string;
  readonly dest?: string;
  readonly message?: string;
}

const FS_ERROR_BRAND = Symbol.for("@poe-code/safe-fs.FsError");

export class FsError extends Error {
  static [Symbol.hasInstance](value: unknown): boolean {
    if (typeof value !== "object" || value === null) return false;
    if (this !== FsError) return Function.prototype[Symbol.hasInstance].call(this, value);
    if (Function.prototype[Symbol.hasInstance].call(FsError, value)) return true;
    const record = value as Record<PropertyKey, unknown>;
    return record[FS_ERROR_BRAND] === true && isErrnoCode(record.code);
  }
  readonly code: ErrnoCode;
  readonly errno: PlatformErrno;
  readonly syscall?: string;
  readonly path?: string;
  readonly dest?: string;

  constructor(code: ErrnoCode, options: FsErrorOptions = {}) {
    if (!isErrnoCode(code)) throw new TypeError(`Unsupported errno code: ${String(code)}`);
    const errno = platform.errno(code);
    const operation = options.syscall ? `, ${options.syscall}` : "";
    const path = options.path === undefined ? "" : ` '${options.path}'`;
    const destination = options.dest === undefined ? "" : ` -> '${options.dest}'`;
    const errorConstructor = Error as ErrorConstructor & { stackTraceLimit: number | undefined };
    const prevStackLimit = errorConstructor.stackTraceLimit;
    errorConstructor.stackTraceLimit = 0;
    try {
      super(`${code}: ${options.message ?? descriptions[code]}${operation}${path}${destination}`, options);
    } finally {
      errorConstructor.stackTraceLimit = prevStackLimit;
    }
    Object.defineProperty(this, FS_ERROR_BRAND, { value: true, enumerable: false, configurable: false, writable: false });
    this.name = "FsError";
    this.code = code;
    this.errno = errno;
    if (options.syscall !== undefined) this.syscall = options.syscall;
    if (options.path !== undefined) this.path = options.path;
    if (options.dest !== undefined) this.dest = options.dest;
  }
}

export function isErrnoCode(code: unknown): code is ErrnoCode {
  return typeof code === "string" && Object.hasOwn(descriptions, code);
}

export function isFsError(error: unknown, code?: ErrnoCode): error is FsError {
  return error instanceof FsError && (code === undefined || error.code === code);
}

export function toFsError(error: unknown, options: FsErrorOptions = {}): FsError {
  if (error instanceof FsError && Object.keys(options).length === 0) return error;
  const source = typeof error === "object" && error !== null
    ? error as Record<string, unknown>
    : {};
  const details: FsErrorOptions = {
    ...(typeof source.syscall === "string" ? { syscall: source.syscall } : {}),
    ...(typeof source.path === "string" ? { path: source.path } : {}),
    ...(typeof source.dest === "string" ? { dest: source.dest } : {}),
    cause: error,
    ...options,
  };
  return new FsError(isErrnoCode(source.code) ? source.code : "EIO", details);
}
