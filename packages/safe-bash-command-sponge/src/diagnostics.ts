import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";

// C-locale strerror descriptions used by moreutils sponge's perror calls.
const descriptions: Readonly<Record<string, string>> = {
  EACCES: "Permission denied", EAGAIN: "Resource temporarily unavailable",
  EBADF: "Bad file descriptor", EBUSY: "Device or resource busy",
  ECANCELED: "Operation canceled", EDQUOT: "Disk quota exceeded",
  EEXIST: "File exists", EFBIG: "File too large",
  EILSEQ: "Invalid or incomplete multibyte or wide character",
  EINTR: "Interrupted system call", EINVAL: "Invalid argument",
  EIO: "Input/output error", EISDIR: "Is a directory",
  ELOOP: "Too many levels of symbolic links", EMFILE: "Too many open files",
  EMLINK: "Too many links", ENAMETOOLONG: "File name too long",
  ENFILE: "Too many open files in system", ENOENT: "No such file or directory",
  ENOMEM: "Cannot allocate memory", ENOSPC: "No space left on device",
  ENOSYS: "Function not implemented", ENOTDIR: "Not a directory",
  ENOTEMPTY: "Directory not empty", ENOTSUP: "Operation not supported",
  EOPNOTSUPP: "Operation not supported", EPERM: "Operation not permitted",
  EPIPE: "Broken pipe", EROFS: "Read-only file system", ESPIPE: "Illegal seek",
  ESTALE: "Stale file handle", ETIMEDOUT: "Connection timed out",
  EXDEV: "Invalid cross-device link",
};

export function spongeDiagnostic(error: unknown, operation: string): string {
  if (error instanceof Error && (error.name === "AbortError" || error.name === "BudgetExceededError")) throw error;
  if (error instanceof PublicDiagnostic) return `sponge: ${error.message}\n`;
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  const description = typeof code === "string" && Object.hasOwn(descriptions, code) ? descriptions[code] : "Input/output error";
  return `${operation}: ${description}\n`;
}
