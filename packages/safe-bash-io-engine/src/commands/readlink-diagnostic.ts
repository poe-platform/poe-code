import type { FsError } from "safe-bash-contracts";
import { quoteShellOperand } from "safe-bash-contracts/escaping";

// strerror text for the portable C/POSIX and C.UTF-8 locales.
const messages: Readonly<Record<FsError["code"], string>> = {
  EACCES: "Permission denied", EAGAIN: "Resource temporarily unavailable",
  EBADF: "Bad file descriptor", EBUSY: "Device or resource busy",
  ECANCELED: "Operation canceled", EEXIST: "File exists", EFBIG: "File too large",
  EILSEQ: "Invalid or incomplete multibyte or wide character", EINTR: "Interrupted system call",
  EINVAL: "Invalid argument", EIO: "Input/output error", EISDIR: "Is a directory",
  ELOOP: "Too many levels of symbolic links", EMFILE: "Too many open files", EMLINK: "Too many links",
  ENAMETOOLONG: "File name too long",
  ENFILE: "Too many open files in system", ENOENT: "No such file or directory",
  ENOMEM: "Cannot allocate memory", ENOSPC: "No space left on device",
  ENOSYS: "Function not implemented", ENOTDIR: "Not a directory",
  ENOTEMPTY: "Directory not empty", ENOTSUP: "Operation not supported",
  EOPNOTSUPP: "Operation not supported", EPERM: "Operation not permitted",
  EPIPE: "Broken pipe", EROFS: "Read-only file system", ESPIPE: "Illegal seek",
  ESTALE: "Stale file handle", ETIMEDOUT: "Connection timed out", EXDEV: "Invalid cross-device link",
};

export function readlinkDiagnostic(error: FsError, env: Readonly<Record<string, string>>, operand: string): string {
  const locale = (env.LC_ALL || env.LC_CTYPE || env.LANG || "C").toLowerCase();
  const quoted = quoteShellOperand(operand, locale.endsWith(".utf-8") || locale.endsWith(".utf8"));
  // quotef uses shell-escape quoting, with colons quoted for diagnostics.
  const needsQuotes = !operand || operand.startsWith("#") || operand.startsWith("~")
    || operand === "{" || operand === "}"
    || [...operand].some(character => " \t\n\r\"'`$\\|&;<>()[]*?!:=^".includes(character))
    || quoted !== `'${operand}'`;
  return `${needsQuotes ? quoted : operand}: ${messages[error.code]}`;
}
