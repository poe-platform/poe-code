import {statFusePath} from '../src/fs/fuse-runtime.js';
import { createNodeFsBridge } from '../src/node/filesystem.js';
import { linkFusePath, setattrFusePath, mkdirFusePath, symlinkFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import type { FuseStat, FuseFileSystem } from "../src/contracts/fuse.js";

import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { FileSystemQuotaError, createQuotaFuseFileSystem } from "../src/fs/quota/index.js";

const bytes = (length: number): Uint8Array => new Uint8Array(length).fill(120);

test("quota counts growth through every hard-linked namespace entry", async () => {
  const raw = createMemoryFuseFileSystem();
  const quota = createQuotaFuseFileSystem((raw), { maxBytes: 128 });
  await writeFuseFile(quota, "/a", bytes(1));
  await linkFusePath(quota, "/a", "/b");
  await assert.rejects(writeFuseFile(quota, "/a", bytes(100)), FileSystemQuotaError);
  assert.equal((await statFusePath(raw, "/a")).size, BigInt(0));
  assert.equal((await statFusePath(raw, "/b")).size, BigInt(0));
  await writeFuseFile(quota, "/b", bytes(64));
  assert.equal((await statFusePath(raw, "/a")).size, BigInt(64));
  await assert.rejects(writeFuseFile(quota, "/a", bytes(1), { ...{}, flag: 'a' }), FileSystemQuotaError);
});

for (const operation of ["write", "append", "append-flag", "truncate", "copy", "stream", "stream-append"] as const) {
  test(`quota admits all alias growth before ${operation}`, async () => {
    const raw = createMemoryFuseFileSystem();
    const quota = createQuotaFuseFileSystem((raw), { maxBytes: 10 });
    await writeFuseFile(quota, "/a", bytes(2));
    await writeFuseFile(quota, "/source", bytes(4));
    await linkFusePath(quota, "/a", "/b");
    const mutate = async () => {
      switch (operation) {
        case "write": return writeFuseFile(quota, "/a", bytes(4));
        case "append": return writeFuseFile(quota, "/b", bytes(2), { ...{}, flag: 'a' });
        case "append-flag": return writeFuseFile(quota, "/a", bytes(2), { flag: "a" });
        case "truncate": return setattrFusePath(quota, "/b", { size: BigInt(4) });
        case "copy": return createNodeFsBridge(quota).copyFile("/source", "/a");
        case "stream": return writeFuseFile(quota, "/a", (async function* () { yield bytes(2); yield bytes(2); })());
        case "stream-append": return writeFuseFile(quota, "/b", (async function* () { yield bytes(2); })(), { flag: "a" });
      }
    };
    await assert.rejects(mutate(), FileSystemQuotaError);
    assert.equal((await statFusePath(raw, "/a")).size, BigInt(operation === "write" || operation === "copy" ? 0 : 2));
    assert.equal((await statFusePath(raw, "/b")).size, BigInt(operation === "write" || operation === "copy" ? 0 : 2));
    await writeFuseFile(quota, "/b", bytes(3));
    assert.equal((await statFusePath(raw, "/a")).size, BigInt(3));
    await setattrFusePath(quota, "/a", { size: BigInt(1) });
    assert.equal((await statFusePath(raw, "/b")).size, BigInt(1));
  });
}

test("quota follows the write referent without charging symlink entries as file aliases", async () => {
  const raw = createMemoryFuseFileSystem();
  const quota = createQuotaFuseFileSystem((raw), { maxBytes: 10 });
  await mkdirFusePath(quota, "/nested");
  await writeFuseFile(quota, "/a", bytes(1));
  await linkFusePath(quota, "/a", "/b");
  await linkFusePath(quota, "/a", "/nested/c");
  await symlinkFusePath(quota, "/a", "/pointer");
  await assert.rejects(writeFuseFile(quota, "/pointer", bytes(3)), FileSystemQuotaError);
  await writeFuseFile(quota, "/pointer", bytes(2));
  for (const path of ["/a", "/b", "/nested/c"]) assert.equal((await statFusePath(raw, path)).size, BigInt(2));
  assert.equal((await statFusePath(raw, "/pointer", {followFinal:false})).size, BigInt(2));
});

function metadataView(raw: FuseFileSystem, transform: (stat: FuseStat, path: string) => FuseStat, comparison = false): FuseFileSystem {
  const core = raw;
  return {
    ...core,
    async lookup(...args) {
      const entry = await core.lookup(...args);
      return { ...entry, attr: transform(entry.attr, "/" + new TextDecoder().decode(args[1])) };
    },
    async getattr(...args) { return transform(await core.getattr(...args), ""); },
    sameInode: comparison ? core.sameInode! : async (ino, other) => ino === other ? true : undefined,
  };
}

function withoutIdentity(stat: FuseStat): FuseStat {
  const result = { ...stat };
  delete result.identityDomain;
  delete result.ino;
  delete result.dev;
  delete result.nlink;
  return result;
}

test("quota does not rely on absent identity or link counts to assume a single alias", async () => {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/a", bytes(1));
  await linkFusePath(raw, "/a", "/b");
  const quota = createQuotaFuseFileSystem(metadataView(raw, withoutIdentity), { maxBytes: 4 });
  await assert.rejects(writeFuseFile(quota, "/a", bytes(3)), FileSystemQuotaError);
  await writeFuseFile(quota, "/b", bytes(2));
  assert.equal((await statFusePath(raw, "/a")).size, BigInt(2));
});

test("quota treats incomplete identity tuples as potentially aliased", async () => {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/a", bytes(1));
  await linkFusePath(raw, "/a", "/b");
  const scopes = { "/a": {}, "/b": {} };
  const view = metadataView(raw, (stat, path) => {
    const result = { ...stat, identityDomain: scopes[path as keyof typeof scopes] ?? {}, nlink: 1n };
    delete result.ino;
    return result;
  });
  const quota = createQuotaFuseFileSystem(view, { maxBytes: 4 });
  await assert.rejects(writeFuseFile(quota, "/a", bytes(3)), FileSystemQuotaError);
  assert.equal((await statFusePath(raw, "/b")).size, BigInt(0));
});

test("quota counts repeated namespace views independently of physical link count", async () => {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/a", bytes(1));
  const mounted = createMountFuseFileSystem([{path:"/",core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:raw,readOnly:false},{path:"/right",core:raw,readOnly:false}]);
  const quota = createQuotaFuseFileSystem((mounted), { maxBytes: 4 });
  assert.equal((await statFusePath(mounted, "/left/a")).nlink, BigInt(1));
  await assert.rejects(writeFuseFile(quota, "/left/a", bytes(3)), FileSystemQuotaError);
  await writeFuseFile(quota, "/left/a", bytes(2));
  assert.equal((await statFusePath(mounted, "/right/a")).size, BigInt(2));
});

test("quota recognizes complete identities in independent backing scopes as distinct", async () => {
  const left = createMemoryFuseFileSystem();
  const right = createMemoryFuseFileSystem();
  await writeFuseFile(left, "/a", bytes(1));
  await writeFuseFile(right, "/a", bytes(1));
  const mounted = createMountFuseFileSystem([{path:"/",core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:left,readOnly:false},{path:"/right",core:right,readOnly:false}]);
  const quota = createQuotaFuseFileSystem(metadataView(mounted, stat => stat, true), { maxBytes: 3 });
  await writeFuseFile(quota, "/left/a", bytes(2));
  assert.equal((await statFusePath(right, "/a")).size, BigInt(1));
});

test("quota does not credit every read alias when one overlay write copies up", async () => {
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/a", bytes(40));
  const left = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower });
  const right = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower });
  const mounted = createMountFuseFileSystem([{path:"/",core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:left,readOnly:false},{path:"/right",core:right,readOnly:false}]);
  const quota = createQuotaFuseFileSystem((mounted), { maxBytes: 30 });
  await assert.rejects(writeFuseFile(quota, "/left/a", bytes(10)), FileSystemQuotaError);
  assert.equal((await statFusePath(left, "/a")).size, BigInt(40));
  assert.equal((await statFusePath(right, "/a")).size, BigInt(40));
});

for (const comparison of ["invalid", null]) test(`quota rejects invalid comparison result ${String(comparison)} before mutation`, async () => {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/a", bytes(1));
  await writeFuseFile(raw, "/distinct", bytes(1));
  const view = new Proxy(metadataView(raw, withoutIdentity), {
    get(target, property) {
      if (property === "sameInode") return async () => comparison;
      return Reflect.get(target, property);
    },
  });
  const quota = createQuotaFuseFileSystem(view, { maxBytes: 8 });
  await assert.rejects(writeFuseFile(quota, "/a", bytes(2)), { code: "EIO" });
  assert.equal((await statFusePath(raw, "/a")).size, BigInt(1));
});

for (const reason of [false, null, 0, ""]) {
  test(`quota preserves cancellation during alias comparison: ${JSON.stringify(reason)}`, async () => {
    const raw = createMemoryFuseFileSystem();
    await writeFuseFile(raw, "/a", bytes(1));
    await writeFuseFile(raw, "/distinct", bytes(1));
    const controller = new AbortController();
    const view = new Proxy(metadataView(raw, withoutIdentity), {
      get(target, property) {
        if (property === "sameInode") return async () => { controller.abort(reason); return true; };
        return Reflect.get(target, property);
      },
    });
    const quota = createQuotaFuseFileSystem(view, { maxBytes: 8 });
    await assert.rejects(writeFuseFile(quota, "/a", bytes(2), { signal: controller.signal }), error => Object.is(error, reason));
    assert.equal((await statFusePath(raw, "/a")).size, BigInt(1));
  });
}

test("quota uses an explicit comparison binding when stat identities are unavailable", async () => {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/a", bytes(1));
  await writeFuseFile(raw, "/distinct", bytes(1));
  const quota = createQuotaFuseFileSystem(metadataView(raw, withoutIdentity, true), { maxBytes: 3 });
  await writeFuseFile(quota, "/a", bytes(2));
  assert.equal((await statFusePath(raw, "/distinct")).size, BigInt(1));
  await linkFusePath(raw, "/a", "/alias");
  await assert.rejects(writeFuseFile(quota, "/a", bytes(1), { ...{}, flag: 'a' }), FileSystemQuotaError);
});

test("quota conservatively reserves possible alias growth without a comparison binding", async () => {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/a", bytes(1));
  await writeFuseFile(raw, "/distinct", bytes(1));
  const quota = createQuotaFuseFileSystem(metadataView(raw, withoutIdentity), { maxBytes: 3 });
  await assert.rejects(writeFuseFile(quota, "/a", bytes(2)), FileSystemQuotaError);
  assert.equal((await statFusePath(raw, "/a")).size, BigInt(0));
});

test("quota serializes competing growth through two names of the same file", async () => {
  const raw = createMemoryFuseFileSystem();
  const quota = createQuotaFuseFileSystem((raw), { maxBytes: 6 });
  await writeFuseFile(quota, "/a", bytes(1));
  await linkFusePath(quota, "/a", "/b");
  const results = await Promise.allSettled([writeFuseFile(quota, "/a", bytes(2), { ...{}, flag: 'a' }), writeFuseFile(quota, "/b", bytes(1), { ...{}, flag: 'a' })]);
  assert.equal(results[0]!.status, "fulfilled");
  assert.equal(results[1]!.status, "rejected");
  assert.equal((await statFusePath(raw, "/a")).size, BigInt(3));
  assert.equal((await statFusePath(raw, "/b")).size, BigInt(3));
});
