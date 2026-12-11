import { Buffer, isUtf8 } from "node:buffer";
import { randomBytes } from "node:crypto";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import type * as FsPromises from "node:fs/promises";
import type { FuseFileSystem } from "../contracts/fuse.js";
import { FsError } from "../contracts/errors.js";
import { FileSystemBridge } from "../bridge/filesystem.js";

export type NodeFsImplementation = Pick<typeof FsPromises,
  | "access" | "appendFile" | "chmod" | "copyFile" | "cp" | "link" | "lstat"
  | "mkdir" | "mkdtemp" | "readFile" | "readdir" | "readlink" | "realpath"
  | "unlink" | "rename" | "rm" | "rmdir" | "stat" | "symlink" | "truncate" | "utimes" | "writeFile"
>;

export interface NodeFsBridgeOptions {
  readonly cwd?: string;
  /** Optional confinement boundary; defaults to cwd. */
  readonly root?: string;
  readonly signal?: AbortSignal;
  /** Trusted per-read backend byte cap, enforced before copying or decoding. */
  readonly readFileMaxBytes?: number;
  /** Reserve host resources; release after decoding and actual backend settlement, including cancellation. */
  readonly reserveReadFile?: () => () => void;
}



export const getNodeFsBridgeProvider = FileSystemBridge.getProvider;

export function createNodeFsBridge(fs: FuseFileSystem, options: NodeFsBridgeOptions = {}): NodeFsImplementation {
  const bridge = new FileSystemBridge<Buffer<ArrayBuffer>>(fs, options, {
    codec: {
      isEncoding: Buffer.isEncoding,
      encode(text, encoding) {
        if (!Buffer.isEncoding(encoding)) throw new TypeError("Invalid encoding");
        return Buffer.from(text, encoding);
      },
      decode(bytes, encoding) {
        if (!Buffer.isEncoding(encoding)) throw new TypeError("Invalid encoding");
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(encoding);
      }
    },
    copyBytes: Buffer.from,
    pathValue(value) {
      if (Buffer.isBuffer(value)) {
        if (!isUtf8(value)) throw new FsError("ENOTSUP", { message: "Node bridge paths must be UTF-8" });
        return value.toString("utf8");
      }
      return value instanceof URL ? fileURLToPath(value) : value;
    },
    randomSuffix() { return randomBytes(6).toString("hex").slice(0, 6); },
    paths: posix
  });
  return bridge;
}
