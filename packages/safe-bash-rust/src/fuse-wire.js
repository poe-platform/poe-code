import { FsError } from "@poe-code/safe-fs/contracts";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const U64_MAX = (1n << 64n) - 1n;
const I128_MIN = -(1n << 127n);
const I128_MAX = (1n << 127n) - 1n;

export class Writer {
  data = new Uint8Array(128);
  view = new DataView(this.data.buffer);
  offset = 0;

  reserve(count) {
    const at = this.offset, end = at + count;
    if (end > 0xffffffff) throw new RangeError("FUSE message exceeds wasm32 memory");
    if (end > this.data.length) {
      const next = new Uint8Array(Math.max(end, Math.min(0xffffffff, this.data.length * 2)));
      next.set(this.data.subarray(0, at));
      this.data = next;
      this.view = new DataView(next.buffer);
    }
    this.offset = end;
    return at;
  }
  u8(value) {
    if (!Number.isInteger(value) || value < 0 || value > 255) throw new RangeError("Invalid FUSE byte");
    const at = this.reserve(1);
    this.data[at] = value;
  }
  bool(value) {
    if (typeof value !== "boolean") throw new TypeError("Invalid FUSE boolean");
    this.u8(Number(value));
  }
  u32(value) {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new RangeError("Invalid FUSE u32");
    const at = this.reserve(4);
    this.view.setUint32(at, value, true);
  }
  u64(value) {
    if (typeof value !== "bigint" || value < 0n || value > U64_MAX) throw new RangeError("Invalid FUSE u64");
    const at = this.reserve(8);
    this.view.setBigUint64(at, value, true);
  }
  i128(value) {
    if (typeof value !== "bigint" || value < I128_MIN || value > I128_MAX) throw new RangeError("Invalid FUSE i128");
    this.u64(value & U64_MAX);
    this.u64((value >> 64n) & U64_MAX);
  }
  raw(value) {
    if (!(value instanceof Uint8Array)) throw new TypeError("Expected FUSE bytes");
    const at = this.reserve(value.length);
    this.data.set(value, at);
  }
  bytes(value) { this.u32(value.length); this.raw(value); }
  string(value) { this.bytes(encoder.encode(value)); }
  finish() { return this.data.subarray(0, this.offset); }
}

export class Reader {
  offset = 0;
  constructor(data) {
    this.data = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }
  take(count) {
    const at = this.offset;
    if (count > this.data.length - at) throw new RangeError("Truncated FUSE message");
    this.offset += count;
    return at;
  }
  u8() { return this.view.getUint8(this.take(1)); }
  bool() {
    const value = this.u8();
    if (value > 1) throw new RangeError("Invalid FUSE boolean");
    return value === 1;
  }
  u32() { return this.view.getUint32(this.take(4), true); }
  u64() { return this.view.getBigUint64(this.take(8), true); }
  i128() {
    const low = this.u64(), high = this.u64();
    return BigInt.asIntN(128, (high << 64n) | low);
  }
  raw(count = this.data.length - this.offset) {
    const start = this.take(count);
    return this.data.subarray(start, this.offset);
  }
  bytes() { return this.raw(this.u32()); }
  string() { return decoder.decode(this.bytes()); }
  end() {
    if (this.offset !== this.data.length) throw new RangeError("Trailing bytes in FUSE message");
  }
}

const kinds = ["file", "directory", "symlink", "character", "fifo", "socket"];
const capabilities = [
  "implicitDirectory", "recursiveRemoval", "conditionalRemoval", "treeRemoval", "treeCleanup",
  "anonymousFiles", "atomicPublication", "preserveIdentityPublication", "permissions", "snapshotRmdir",
];

const fixed = name => ({
  put(writer, value) { writer[name](value); },
  get(reader) { return reader[name](); },
});
const u32 = fixed("u32"), u64 = fixed("u64"), i128 = fixed("i128");
const bool = fixed("bool"), bytes = fixed("bytes"), raw = fixed("raw"), string = fixed("string");

function optional(type) {
  return {
    put(w, value, refs) {
      w.bool(value !== undefined);
      if (value !== undefined) type.put(w, value, refs);
    },
    get(r, refs) { return r.bool() ? type.get(r, refs) : undefined; },
  };
}
function choice(values) {
  return {
    put(w, value) {
      const index = values.indexOf(value);
      if (index < 0) throw new RangeError("Unknown FUSE enum value " + String(value));
      w.u8(index);
    },
    get(r) {
      const index = r.u8();
      if (index >= values.length) throw new RangeError("Unknown FUSE enum discriminant");
      return values[index];
    },
  };
}
function array(type) {
  return {
    put(w, items, refs) {
      w.u32(items.length);
      for (const value of items) type.put(w, value, refs);
    },
    get(r, refs) {
      const count = r.u32(), result = [];
      for (let i = 0; i < count; i++) result.push(type.get(r, refs));
      return result;
    },
  };
}
function record(fields) {
  return {
    put(w, value, refs) {
      for (const [name, type, fallback] of fields) {
        const field = value?.[name];
        type.put(w, field === undefined ? fallback : field, refs);
      }
    },
    get(r, refs) {
      const result = {};
      for (const [name, type, fallback] of fields) {
        const value = type.get(r, refs);
        if (value === undefined || (Array.isArray(fallback) && value.length === 0)) continue;
        result[name] = value;
      }
      return result;
    },
  };
}
function reference(kind) {
  return {
    put(w, value, refs) {
      const key = refs.key(kind, value);
      w.u64(key.scope); w.u64(key.id);
    },
    get(r, refs) { return refs.token(kind, r.u64(), r.u64()); },
  };
}
const inode = reference("inode"), file = reference("file"), directory = reference("directory");
const revision = {
  put(w, value, refs) { w.bytes(refs.revisionBytes(value)); },
  get(r, refs) { return refs.revision(r.bytes()); },
};
const requiredEntry = {
  put(w, value, refs) { w.bool(value !== null); if (value !== null) revision.put(w, value, refs); },
  get(r, refs) { return r.bool() ? revision.get(r, refs) : null; },
};
const expected = {
  put(w, value, refs) {
    w.u8(value === undefined ? 0 : value === null ? 1 : 2);
    if (value != null) revision.put(w, value, refs);
  },
  get(r, refs) {
    switch (r.u8()) {
      case 0: return undefined;
      case 1: return null;
      case 2: return revision.get(r, refs);
      default: throw new RangeError("Invalid FUSE entry condition");
    }
  },
};
const guardFields = [
  ["entries", array(record([["parent", inode], ["name", bytes], ["expected", requiredEntry]])), []],
  ["ancestors", array(record([["parent", inode], ["name", bytes], ["ino", inode]])), []],
];
const access = choice(["read", "write", "readwrite"]);
const synchronization = choice([undefined, "data", "all"]);
const writeOperation = choice([undefined, "write", "append"]);
const special = choice([undefined, "character", "fifo", "socket", "block"]);
const kind = choice(kinds);
const count = {
  put(w, n) {
    if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("Invalid lookup count");
    w.u64(BigInt(n));
  },
  get(r) {
    const n = r.u64();
    if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("Inexact lookup count");
    return Number(n);
  },
};

const byteLimit = {
  put(w, value) {
    const bounded = value !== undefined && value !== Infinity;
    w.bool(bounded);
    if (bounded) count.put(w, value);
  },
  get(r) { return r.bool() ? count.get(r) : undefined; },
};

const unsignedStat = record([
  ["uid", optional(u32)], ["gid", optional(u32)], ["nlink", optional(u64)],
  ["allocatedBytes", optional(u64)], ["ioBlockSize", optional(u64)], ["preferredIoBlockSize", optional(u64)],
  ["changeVersion", optional(u64)], ["filesystemType", optional(string)],
]);
const timeStat = record(["atimeNs", "mtimeNs", "ctimeNs", "birthtimeNs"].map(key => [key, optional(i128)]));
const stat = {
  put(w, value, refs) {
    if (value.mode === undefined) refs.unsupported("mode");
    kind.put(w, value.type); w.u64(value.size); w.u32(value.mode);
    unsignedStat.put(w, value, refs);
    const identified = value.identityDomain !== undefined && value.dev !== undefined && value.ino !== undefined;
    w.bool(identified);
    if (identified) {
      const { tag, scope } = refs.domainKey(value.identityDomain);
      w.u8(tag); w.u64(scope); w.u64(value.dev); w.u64(value.ino);
    }
    optional(u64).put(w, value.rdevMajor);
    optional(u64).put(w, value.rdevMinor);
    timeStat.put(w, value, refs);
    w.u32(capabilities.reduce((mask, key, bit) => value[key] === true ? mask | (1 << bit) : mask, 0));
    optional(revision).put(w, value.revision, refs);
  },
  get(r, refs) {
    const result = { type: kind.get(r), size: r.u64(), mode: r.u32(), ...unsignedStat.get(r, refs) };
    if (r.bool()) {
      result.identityDomain = refs.domain(r.u8(), r.u64());
      result.dev = r.u64(); result.ino = r.u64();
    }
    for (const key of ["rdevMajor", "rdevMinor"]) {
      if (r.bool()) result[key] = r.u64();
    }
    Object.assign(result, timeStat.get(r, refs));
    const mask = r.u32();
    for (const [bit, key] of capabilities.entries()) result[key] = Boolean(mask & (1 << bit));
    if (r.bool()) result.revision = revision.get(r, refs);
    return result;
  },
};
const entry = record([["ino", inode], ["attr", stat], ["boundary", optional(inode)]]);
const cleanup = {
  put(w, value, refs) { w.u64(refs.leaseId("cleanup", value)); },
  get(r, refs) { return refs.lease("cleanup", r.u64()); },
};
const restore = {
  put(w, value, refs) { w.u64(refs.leaseId("restore", value)); },
  get(r, refs) { return refs.lease("restore", r.u64()); },
};
function extendedEntry(fields) {
  const extra = record(fields);
  return {
    put(w, value, refs) { entry.put(w, value, refs); extra.put(w, value, refs); },
    get(r, refs) { return { ...entry.get(r, refs), ...extra.get(r, refs) }; },
  };
}
const created = extendedEntry([["fh", file], ["creation", choice(["created", "opened", "truncated"])], ["cleanup", optional(cleanup)]]);
const remove = record([["expected", optional(revision)], ["returnReceipt", bool, false], ...guardFields]);
const receipt = optional(record([["entry", stat], ["parent", stat]]));
const dirent = record([["name", bytes], ["type", kind], ["nextOffset", u64]]);
const backup = optional(record([["parent", inode], ["name", bytes], ["expected", requiredEntry], ...guardFields, ["rename", bool, false]]));
const publicationFields = record([
  ["expected", requiredEntry], ["maxBytes", byteLimit], ["mode", optional(u32)],
  ["atimeNs", optional(i128)], ["mtimeNs", optional(i128)], ["ownCleanup", bool, false],
  ["preserveIdentity", bool, false],
  ["backup", backup],
  ["remove", guardFields[0][1], []], ...guardFields,
]);
function publicationOptions(value) {
  if (value?.preserveIdentity && value.backup?.rename) {
    throw new FsError("EINVAL", { syscall: "publish", message: "cannot preserve and displace the same inode" });
  }
  return value;
}
const publication = {
  put(w, value, refs) { publicationFields.put(w, publicationOptions(value), refs); },
  get(r, refs) { return publicationOptions(publicationFields.get(r, refs)); },
};
const published = extendedEntry([["cleanup", optional(cleanup)]]);
const batchFiles = array(record([
  ["parent", inode], ["name", bytes], ["source", u32], ["expected", requiredEntry],
  ["maxBytes", byteLimit], ["mode", optional(u32)], ["atimeNs", optional(i128)], ["mtimeNs", optional(i128)],
]));
const batchResult = array(entry);
function publicationStatus(batch) {
  const value = batch ? batchResult : published;
  return {
    put(w, status, refs) {
      w.u8(status.tag);
      if (status.tag === 2) value.put(w, status.value, refs);
      else if (status.tag === 3) w.string(status.error);
      else if (status.tag < 2 && batch) w.u32(status.index);
      else if (status.tag > 3) throw new RangeError("Invalid publication status");
    },
    get(r, refs) {
      const tag = r.u8();
      if (tag === 2) return { tag, value: value.get(r, refs) };
      if (tag === 3) return { tag, error: r.string() };
      if (tag < 2) return batch ? { tag, index: r.u32() } : { tag };
      throw new RangeError("Invalid publication status");
    },
  };
}
const singleStatus = publicationStatus(false), batchStatus = publicationStatus(true);
const publicationStep = {
  put(w, step) {
    w.u8(step.tag);
    if (step.tag === 0) w.bytes(step.chunk);
    else if (step.tag === 3) w.string(step.error);
    else if (step.tag > 3) throw new RangeError("Invalid publication step");
  },
  get(r) {
    const tag = r.u8();
    if (tag === 0) return { tag, chunk: r.bytes() };
    if (tag === 3) return { tag, error: r.string() };
    if (tag < 3) return { tag };
    throw new RangeError("Invalid publication step");
  },
};
// Access frames without a known append size end after the existing options.
const appendBytes = {
  put(w, value) { if (value !== undefined) w.u64(value); },
  get(r) { return r.offset === r.data.length ? undefined : r.u64(); },
};
const empty = { put() {}, get() {} };
// The argument order here is the retained wire ABI; setattr's public argument order differs.
const operations = {
  root: [[], inode], pathLimits: [[], record([["maxPathBytes", u32], ["maxPathComponents", u32]])], destroy: [[], empty],
  lookup: [[inode, bytes], entry], forget: [[inode, count], empty],
  sameInode: [[inode, inode], choice([undefined, true, false])],
  access: [[inode, u32, record([["synchronization", synchronization], ["writeOperation", writeOperation], ["appendBytes", appendBytes]])], empty],
  getattr: [[inode, optional(file), record([["expected", optional(revision)]])], stat],
  getpath: [[inode], raw],
  getxattr: [[inode, string], optional(bytes)], listxattr: [[inode], array(string)],
  ioctl: [[inode, file, string, bytes], raw],
  open: [[inode, record([["access", access, "read"], ["special", special], ["synchronization", synchronization], ["writeOperation", writeOperation], ...guardFields])], file],
  openSnapshot: [[inode], file],
  openReadRange: [[inode, u64, optional(u64)], file],
  read: [[inode, file, u64, u32], raw],
  write: [[inode, file, u64, bytes, record(guardFields)], u32],
  append: [[inode, file, bytes, record(guardFields)], record([["count", u32], ["position", optional(u64)]])],
  flush: [[inode, file], empty], fsync: [[inode, file, bool], empty],
  release: [[inode, file, record([["discard", bool, false]])], empty],
  opendir: [[inode], directory],
  readdir: [[inode, directory, u64, u32], record([["entries", array(dirent)], ["eof", bool]])],
  fsyncdir: [[inode, directory, bool], empty],
  releasedir: [[inode, directory], empty],
  confirmFollow: [[record([
    ["root", inode], ["link", record([["parent", inode], ["name", bytes], ["ino", inode]])],
    ["operand", bytes], ["canonical", bytes], ["confined", bool], ["followFinal", bool],
    ["allowMissing", bool], ["absolutePrefix", optional(bytes)],
  ])], empty],
  readlink: [[inode], raw], seekEnd: [[inode, file], u64],
  probeRead: [[inode, file], choice(["ready", "blocked", "unknown"])],
  fileInfo: [[inode, file], record([["publication", choice([undefined, "conditional", "staged"])], ["seekable", bool], ["appendPosition", bool, false], ["wholeFile", bool, false]])],
  create: [[inode, bytes, record([["flag", choice(["w", "wx", "a", "ax"])], ["access", access, "write"], ["synchronization", synchronization], ["writeOperation", writeOperation], ["mode", optional(u32)], ["ownCleanup", bool, false], ["expected", expected], ...guardFields])], created],
  createAnonymous: [[inode, u32], created],
  mkdir: [[inode, bytes, optional(u32), record([["materialize", bool, false], ["ownCleanup", bool, false], ["restoreMode", optional(u32)], ["expected", expected], ...guardFields])], extendedEntry([["cleanup", optional(cleanup)], ["modeRestore", optional(restore)]])],
  setattr: [[inode, optional(file), record([["size", optional(u64)], ["mode", optional(u32)], ["uid", optional(u32)], ["gid", optional(u32)], ["atimeNs", optional(i128)], ["mtimeNs", optional(i128)]]), record([["expected", optional(revision)], ...guardFields])], stat],
  rename: [[inode, bytes, inode, bytes, record([["noReplace", bool, false], ...guardFields])], empty],
  symlink: [[inode, bytes, bytes, record(guardFields)], entry],
  link: [[inode, inode, bytes, record([["expected", expected], ...guardFields, ["backup", backup]])], entry],
  checkLink: [[inode, bytes, inode, bytes], empty],
  unlink: [[inode, bytes, remove], receipt], rmdir: [[inode, bytes, remove], receipt],
  checkEntries: [[record(guardFields)], empty],
  publish: [[inode, bytes, u32, publication], published],
  publishSymlink: [[inode, bytes, bytes, publication], entry],
  publishBatch: [[batchFiles, record(guardFields)], batchResult],
  publishBatchBegin: [[batchFiles, record(guardFields)], record([["stream", u32], ["status", batchStatus]])],
  publishBatchStep: [[u32, u32, publicationStep], batchStatus],
  publishBegin: [[inode, bytes, publication], record([["stream", u32], ["status", singleStatus]])],
  publishStep: [[u32, publicationStep], singleStatus],
  removeRecursive: [[inode, bytes, remove], empty],
  removeTree: [[inode, bytes, record([["expected", revision], ...guardFields])], empty],
  prepareTreeCleanup: [[inode, bytes, inode, record(guardFields)], cleanup],
  checkTreeCleanup: [[cleanup, inode], empty],
  trashPut: [[inode, bytes], empty],
  trashList: [[inode], array(record([["item", string], ["path", string], ["deletionDate", string]]))],
  trashRestore: [[inode, string], empty],
  cleanupRemove: [[u64], empty], cleanupClose: [[u64], empty], restore: [[u64], empty],
};

export function encodeRequest(operation, args, refs) {
  const writer = new Writer();
  writer.string(operation);
  const [inputs] = operations[operation];
  for (const [index, input] of inputs.entries()) input.put(writer, args[index], refs);
  return writer.finish();
}
export function decodeRequest(message, refs) {
  const reader = new Reader(message);
  const operation = reader.string();
  if (!Object.hasOwn(operations, operation)) throw new RangeError("Unknown FUSE operation");
  const args = operations[operation][0].map(input => input.get(reader, refs));
  reader.end();
  return { operation, args };
}
export function encodeResult(operation, value, refs) {
  const writer = new Writer();
  operations[operation][1].put(writer, value, refs);
  return writer.finish();
}
export function decodeResult(operation, data, refs) {
  const reader = new Reader(data);
  const result = operations[operation][1].get(reader, refs);
  reader.end();
  return result;
}

export function requestArity(operation) { return operations[operation][0].length; }
