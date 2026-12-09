import { FsError } from "./errors.js";
import type { FileType, FsOptions } from "./filesystem.js";

/** Owned Unix path bytes. No decoding, normalization, or namespace authorization. */
export class BytePath {
  readonly #value: Uint8Array;
  constructor(value: Uint8Array) {
    if (!(value instanceof Uint8Array)) {
      throw new FsError("EINVAL", { syscall: "bytePath" });
    }
    this.#value = new Uint8Array(value);
    if (this.#value.length === 0 || this.#value.includes(0)) {
      throw new FsError("EINVAL", { syscall: "bytePath" });
    }
  }
  bytes(): Uint8Array { return this.#value.slice(); }
}

/** JSON representation: octets, never a UTF-8 replacement string. */
export function encodeBytePath(path: BytePath): number[] {
  return Array.from(BytePath.prototype.bytes.call(path));
}

export function decodeBytePath(value: unknown): BytePath {
  if (!Array.isArray(value)) throw new FsError("EINVAL", { syscall: "bytePath" });
  const octets = Array.from({ length: value.length }, (_, index) => {
    if (!Object.hasOwn(value, index)) throw new FsError("EINVAL", { syscall: "bytePath" });
    return value[index];
  });
  if (octets.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw new FsError("EINVAL", { syscall: "bytePath" });
  }
  return new BytePath(Uint8Array.from(octets));
}

/** Admit legacy numbers before conversion; native off_t profile is signed 64-bit. */
export function fileOffset(value: number | bigint): bigint {
  if (typeof value !== "bigint" && (typeof value !== "number" || !Number.isSafeInteger(value))) {
    throw new FsError("EINVAL", { syscall: "offset" });
  }
  const exact = BigInt(value);
  if (exact < 0n || exact > 9223372036854775807n) throw new FsError("EINVAL", { syscall: "offset" });
  return exact;
}

export function encodeFileOffset(value: bigint): string {
  if (typeof value !== "bigint") throw new FsError("EINVAL", { syscall: "offset" });
  return fileOffset(value).toString();
}

export function decodeFileOffset(value: unknown): bigint {
  if (typeof value !== "string" || value.length === 0 || value.length > 19 ||
      (value.length > 1 && value[0] === "0") || [...value].some(char => char < "0" || char > "9")) {
    throw new FsError("EINVAL", { syscall: "offset" });
  }
  return fileOffset(BigInt(value));
}

export type SpecialFileType = "character" | "fifo" | "socket";
export type ObjectFileType = FileType | SpecialFileType;

export interface ExactFileStat {
  readonly type: ObjectFileType;
  readonly size: bigint;
  readonly allocatedBytes?: bigint;
  /** Observed link count, including zero for an unlinked retained object; not identity. */
  readonly nlink?: bigint;
  readonly mode?: number;
  readonly uid?: number;
  readonly gid?: number;
  readonly atimeNs?: bigint;
  readonly mtimeNs?: bigint;
  readonly ctimeNs?: bigint;
}

/** Metadata updates affect the retained object. No implicit recursive/path fallback. */
export interface ObjectMetadata {
  readonly mode?: number;
  readonly uid?: number;
  readonly gid?: number;
  readonly atimeNs?: bigint;
  readonly mtimeNs?: bigint;
}

/** Cursor operation on the same retained open description. Aliases share its
 * cursor; close ownership remains with the enclosing handle. No numeric fallback. */
export interface ExactFileSeekHandle {
  seek(position: bigint, options?: FsOptions): Promise<void>;
}

export type WireExactFileStat = Omit<ExactFileStat, "size" | "allocatedBytes" | "nlink" | "atimeNs" | "mtimeNs" | "ctimeNs"> & {
  readonly size: string;
  readonly allocatedBytes?: string;
  readonly nlink?: string;
  readonly atimeNs?: string;
  readonly mtimeNs?: string;
  readonly ctimeNs?: string;
};

export type WireObjectMetadata = Omit<ObjectMetadata, "atimeNs" | "mtimeNs"> & {
  readonly atimeNs?: string;
  readonly mtimeNs?: string;
};

export function encodeObjectMetadata(value: ObjectMetadata): WireObjectMetadata {
  const { atimeNs, mtimeNs, ...rest } = value;
  const wire = {
    ...rest,
    ...(atimeNs === undefined ? {} : { atimeNs: encodeFileTimestamp(atimeNs) }),
    ...(mtimeNs === undefined ? {} : { mtimeNs: encodeFileTimestamp(mtimeNs) }),
  };
  decodeObjectMetadata(wire);
  return wire;
}

export function decodeObjectMetadata(value: unknown): ObjectMetadata {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new FsError("EINVAL");
  const result: { mode?: number; uid?: number; gid?: number; atimeNs?: bigint; mtimeNs?: bigint } = {};
  for (const [key, field] of Object.entries(value)) {
    if (key === "atimeNs" || key === "mtimeNs") {
      if (typeof field !== "string" || field.length === 0 || field.length > 20) throw new FsError("EINVAL");
      const digits = field.startsWith("-") ? field.slice(1) : field;
      if (digits.length === 0 || [...digits].some(char => char < "0" || char > "9")) throw new FsError("EINVAL");
      const exact = BigInt(field);
      if (exact.toString() !== field || exact < -9223372036854775808n || exact > 9223372036854775807n) throw new FsError("EINVAL");
      result[key] = exact;
    } else if (key === "mode" || key === "uid" || key === "gid") {
      if (typeof field !== "number" || !Number.isSafeInteger(field) || field < 0 || field > (key === "mode" ? 0o7777 : 4294967294)) throw new FsError("EINVAL");
      result[key] = field;
    } else {
      throw new FsError("ENOTSUP");
    }
  }
  return result;
}

/** Signed nanoseconds since Unix epoch; admit exact values before serialization. */
export function encodeFileTimestamp(value: bigint): string {
  if (typeof value !== "bigint" || value < -9223372036854775808n || value > 9223372036854775807n) throw new FsError("EINVAL");
  return value.toString();
}
