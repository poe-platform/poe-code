import { FsError } from "@poe-code/safe-fs/contracts";

let nextHostScope = 1n << 63n, nextDomain = 1n;
const hostDomains = new WeakMap();

export function fuseReferences(host, call, sharedDomains) {
  if (host && nextHostScope >= 1n << 64n) throw new FsError("ENOSPC", { syscall: "fuse" });
  const scope = host ? nextHostScope++ : 0n, byKey = new Map(), byObject = new WeakMap();
  const domains = sharedDomains ?? new Map(), revisions = new Map(), revisionKeys = new WeakMap();
  const leases = new Map(), leaseKeys = new WeakMap();
  let next = 1n;
  const fail = code => { throw new FsError(code, { syscall: "fuse" }); };
  function save(kind, idScope, id, value) {
    const key = kind + "/" + idScope + "/" + id;
    const item = { kind, scope: idScope, id, value, key, pins: 0, lookups: 0, boundaries: new Set() };
    byKey.set(key, item);
    byObject.set(value, item);
    return item;
  }
  function itemOf(value) {
    const item = byObject.get(value);
    if (!item || byKey.get(item.key) !== item) fail("EBADF");
    return item;
  }
  function unpin(value, count = 1) {
    const item = itemOf(value);
    item.pins -= count;
    if (item.pins < 0) fail("EIO");
    if (item.pins || item.root) return;
    byKey.delete(item.key);
    byObject.delete(value);
    for (const boundary of item.boundaries) unpin(boundary);
  }
  const api = {
    scope,
    unsupported(field) { throw new FsError("ENOTSUP", { syscall: "fuse", message: "Missing " + field }); },
    key(kind, value) {
      const existing = byObject.get(value);
      if (existing && existing.kind === kind && byKey.get(existing.key) === existing) return existing;
      if (!host || existing || !value || typeof value !== "object") fail("EBADF");
      return save(kind, scope, next++, value);
    },
    token(kind, idScope, id) {
      const existing = byKey.get(kind + "/" + idScope + "/" + id);
      if (existing) return existing.value;
      if (host) fail("EBADF");
      return save(kind, idScope, id, Object.freeze({})).value;
    },
    root(value) {
      api.key("inode", value).root = true;
    },
    acquire(op, args, result) {
      if (op === "publishBatch" || op === "publishBatchBegin" || op === "publishBatchStep") {
        if (Array.isArray(result)) for (const entry of result) api.acquire("publish", [], entry);
      } else if (op === "open" || op === "openSnapshot" || op === "openReadRange" || op === "opendir") {
        const handle = itemOf(result);
        handle.ino = args[0]; handle.pins++;
        itemOf(args[0]).pins++;
      } else if (result?.attr && result.ino) {
        const item = itemOf(result.ino);
        item.pins++; item.lookups++;
        if (result.fh) {
          const handle = itemOf(result.fh);
          handle.ino = result.ino; handle.pins++; item.pins++;
        }
        if (result.boundary && result.boundary !== result.ino && !item.boundaries.has(result.boundary)) {
          item.boundaries.add(result.boundary);
          itemOf(result.boundary).pins++;
        }
      }
    },
    retire(op, args) {
      if (op === "forget") {
        const ino = itemOf(args[0]), count = args[1];
        if (!Number.isSafeInteger(count) || count < 0 || count > ino.lookups) fail("EINVAL");
        ino.lookups -= count;
        unpin(args[0], count);
      } else if (op === "release" || op === "releasedir") {
        if (itemOf(args[1]).ino !== args[0]) fail("EBADF");
        unpin(args[1]); unpin(args[0]);
      }
    },
    domainKey(value) {
      let id = hostDomains.get(value);
      if (!id) { id = nextDomain++; hostDomains.set(value, id); }
      sharedDomains?.set("2/" + id, value);
      return { tag: 2, scope: id };
    },
    domain(tag, id) {
      if (tag > 3) fail("EIO");
      const key = tag + "/" + id;
      if (!domains.has(key)) domains.set(key, Object.freeze({}));
      return domains.get(key);
    },
    revisionBytes(value) {
      const known = revisionKeys.get(value);
      if (known) return known;
      if (!host || !value || typeof value !== "object") fail("EAGAIN");
      const id = next++, bytes = new Uint8Array(8);
      new DataView(bytes.buffer).setBigUint64(0, id, true);
      revisions.set(id, value);
      revisionKeys.set(value, bytes);
      return bytes;
    },
    revision(bytes) {
      if (host) {
        if (bytes.length !== 8) fail("EAGAIN");
        return revisions.get(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0, true)) ?? fail("EAGAIN");
      }
      const value = Object.freeze({});
      revisionKeys.set(value, bytes.slice());
      return value;
    },
    leaseId(kind, value) {
      const known = leaseKeys.get(value);
      if (known?.kind === kind && leases.get(known.id) === known) return known.id;
      if (!host || known || !value || typeof value !== "object") fail("EBADF");
      const id = next++, item = { kind, id, value };
      leases.set(id, item); leaseKeys.set(value, item);
      return id;
    },
    lease(kind, id) {
      if (host) {
        const known = leases.get(id);
        if (known?.kind !== kind) fail("EBADF");
        return known.value;
      }
      let closing;
      const run = (op, options) => {
        if (!closing) {
          closing = Promise.resolve().then(() => call(op, [id], options));
          leases.delete(id);
        }
        return closing;
      };
      const value = kind === "cleanup" ? { remove: options => run("cleanupRemove", options), close: () => run("cleanupClose") }
        : { restore: () => run("restore") };
      const item = { kind, id, value };
      leases.set(id, item);
      leaseKeys.set(value, item);
      return value;
    },
    takeLease(kind, id) {
      const value = api.lease(kind, id);
      leases.delete(id);
      return value;
    },
    async close(retire = true) {
      const pending = [...leases.values()];
      byKey.clear(); revisions.clear(); leases.clear();
      if (!sharedDomains) domains.clear();
      if (!retire) return;
      const settled = await Promise.allSettled(pending.map(({ kind, value }) => kind === "cleanup" ? value.close() : value.restore()));
      for (const item of settled) if (item.status === "rejected") throw item.reason;
    },
  };
  return api;
}
