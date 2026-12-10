import { compareFuseInodes, readFuseFile, registerFuseIdentity, resolveFuseIdentity, resolveFusePath, statFusePath, type FuseFileSystem, type FuseStat, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../../src/contracts/errors.js";

import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../../src/fs/mount/index.js";
import { run } from "../../../commands/helpers.js";
import { createCpCommands } from "../../../../src/commands/cp/index.js";
import { createReadOnlyFuseFileSystem } from "../../../../src/fs/readonly/index.js";
import { MockS3Client, createS3FuseFileSystem, createS3Transport } from "../../../../src/fs/s3/index.js";
import type { S3HeadOutput } from "../../../../src/fs/s3/index.js";
import { createWebDavFuseFileSystem } from "../../../../src/fs/webdav/index.js";
import { MockDav } from "../../../fs/webdav/mock.js";

const sourceBytes = new Uint8Array([0, 255, 195, 169, 10]);
const targetBytes = new Uint8Array([79, 76, 68]);
function backend(kind: "memory" | "s3" | "webdav"): FuseFileSystem {
  if (kind === "memory") return createMemoryFuseFileSystem();
  if (kind === "s3") {
    const client = new MockS3Client({ buckets: ["fixture"] });
    const transport = createS3Transport(client, client.capabilities);
    return createS3FuseFileSystem({ bucket: "fixture", transport: { ...transport, headObject: (...args) => transport.headObject(...args) } });
  }
  const store = new MockDav();
  const fetch = store.createFetch();
  return createWebDavFuseFileSystem({ baseUrl: "https://independent.test/dav/", fetch: (...args) => fetch(...args), requestStreamSupport: true });
}
function view(backing: FuseFileSystem, omit: boolean, effects: string[]): FuseFileSystem {
  const strip = (stat: FuseStat): FuseStat => {
    const { identityDomain: ignoredScope, dev: ignoredDev, ino: ignoredIno, ...rest } = stat;
    return rest;
  };
  const overrides: Partial<FuseFileSystem> = {
    async lookup(parent, name, options) {
      const mapped = parent === backing.root && new TextDecoder().decode(name) === "target" ? new TextEncoder().encode("source") : name;
      const entry = await backing.lookup(parent, mapped, options);
      return omit ? { ...entry, attr: strip(entry.attr) } : entry;
    },
    async getattr(...args) { const stat = await backing.getattr(...args); return omit ? strip(stat) : stat; },
    read(...args) { effects.push("read"); return backing.read(...args); },
    write(...args) { effects.push("write"); return backing.write!(...args); },
    publish(...args) { effects.push("publish"); return backing.publish!(...args); },
  };
  const remapped = new Proxy(backing, { get(target, key) {
    if (key === "sameInode" && omit) return undefined;
    if (Object.hasOwn(overrides, key)) return Reflect.get(overrides, key);
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  if (!omit) registerFuseIdentity(remapped, (ino, options) => resolveFuseIdentity(backing, ino, options));
  return remapped;
}

for (const kind of ["memory", "s3", "webdav"] as const) {
  test(`independent ${kind}: faithful late writers copy bytes but cannot overwrite a readonly-view alias`, async () => {
    const source = backend(kind), destination = backend(kind);
    await writeFuseFile(source, "/source", sourceBytes); await writeFuseFile(destination, "/target", targetBytes);
    let writes = 0;
    const write = destination.write!.bind(destination);
    destination.write = (...args) => { writes++; return write(...args); };
    const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/source",core:source,readOnly:false},{path:"/target",core:destination,readOnly:false},{path:"/alias",core:createReadOnlyFuseFileSystem(destination),readOnly:false}]);
    const copied = await run("cp", ["/source/source", "/target/target"], { fs: mount, commands: createCpCommands() });
    assert.equal(copied.exitCode, 0, copied.stderr);
    assert.deepEqual(await readFuseFile(source, "/source"), sourceBytes);
    assert.deepEqual(await readFuseFile(destination, "/target"), sourceBytes);
    assert.ok(writes > 0);
    const before = writes;
    const refused = await run("cp", ["/alias/target", "/target/target"], { fs: mount, commands: createCpCommands() });
    assert.equal(refused.exitCode, 1);
    assert.match(refused.stderr, /same file/);
    assert.equal(writes, before);
    assert.deepEqual(await readFuseFile(destination, "/target"), sourceBytes);
  });
  test(`independent ${kind}: honest opaque remapping refuses both directions before content acquisition`, async () => {
    const backing = backend(kind);
    await writeFuseFile(backing, "/source", sourceBytes); await writeFuseFile(backing, "/keep", targetBytes);
    const effects: string[] = [];
    const remapped = view(backing, true, effects);
    const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/backing",core:backing,readOnly:false},{path:"/mapped",core:remapped,readOnly:false}]);
    const original = await resolveFusePath(backing, "/source"), alias = await resolveFusePath(remapped, "/target");
    try { assert.equal(await compareFuseInodes(backing, original.ino, remapped, alias.ino, {}), undefined); }
    finally { await original.forget(); await alias.forget(); }
    {
      const refused = await run("cp", ["/backing/source", "/mapped/target"], { fs: mount, commands: createCpCommands() });
      assert.equal(refused.exitCode, 1);
      assert.match(refused.stderr, /ENOTSUP/);
    }
    {
      const refused = await run("cp", ["/mapped/target", "/backing/source"], { fs: mount, commands: createCpCommands() });
      assert.equal(refused.exitCode, 1);
      assert.match(refused.stderr, /ENOTSUP/);
    }
    assert.deepEqual(effects, []);
    assert.deepEqual(await readFuseFile(backing, "/source"), sourceBytes);
    assert.deepEqual(await readFuseFile(backing, "/keep"), targetBytes);
  });
  for (const mode of ["error", "cancel"] as const) {
    test(`independent ${kind}: explicit ${mode} cannot become qualified publication`, async () => {
      const source = backend(kind), destination = backend(kind === "memory" ? "s3" : "memory");
      await writeFuseFile(source, "/source", sourceBytes); await writeFuseFile(destination, "/target", targetBytes);
      const controller = new AbortController();
      const marker = new FsError(mode === "error" ? "EACCES" : "ECANCELED", { message: "independent marker" });
      registerFuseIdentity(source, async (_ino, options) => { if (mode === "error") throw marker; controller.abort(marker); options.signal?.throwIfAborted(); return undefined; });
      const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:source,readOnly:false},{path:"/right",core:destination,readOnly:false}]);
      const left = await resolveFusePath(mount, "/left/source"), right = await resolveFusePath(mount, "/right/target");
      try {
        await assert.rejects(compareFuseInodes(mount, left.ino, mount, right.ino, { signal: controller.signal }), error => {
          assert.equal(error, marker);
          assert.ok(error instanceof FsError);
          assert.equal(error.code, mode === "error" ? "EACCES" : "ECANCELED");
          assert.equal(error.syscall, marker.syscall);
          assert.equal(error.path, marker.path);
          assert.equal(error.dest, marker.dest);
          assert.equal(error.cause, marker.cause);
          return true;
        });
      } finally { await left.forget(); await right.forget(); }
      if (mode === "error") {
        const result = await run("cp", ["/left/source", "/right/target"], { fs: mount, commands: createCpCommands() });
        assert.equal(result.exitCode, 1);
        assert.match(result.stderr, /independent marker/);
      } else {
        await assert.rejects(run("cp", ["/left/source", "/right/target"], { fs: mount, signal: controller.signal, commands: createCpCommands() }), error => error === marker);
      }
      assert.deepEqual(await readFuseFile(source, "/source"), sourceBytes);
      assert.deepEqual(await readFuseFile(destination, "/target"), targetBytes);
    });
  }
}

test("independent truthful remapping retains actual native identity rather than making all remappers unusable", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/source", sourceBytes); await writeFuseFile(backing, "/donor", targetBytes);
  const effects: string[] = [];
  const mapped = view(backing, false, effects);
  const alias = await resolveFusePath(mapped, "/target"), original = await resolveFusePath(backing, "/source");
  try { assert.equal(await compareFuseInodes(mapped, alias.ino, backing, original.ino, {}), true); }
  finally { await alias.forget(); await original.forget(); }
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/backing",core:backing,readOnly:false},{path:"/mapped",core:mapped,readOnly:false}]);
  const refused = await run("cp", ["/backing/source", "/mapped/target"], { fs: mount, commands: createCpCommands() });
  assert.equal(refused.exitCode, 1);
  assert.match(refused.stderr, /same file/);
  assert.deepEqual(effects, []);
  const copied = await run("cp", ["/backing/donor", "/mapped/target"], { fs: mount, commands: createCpCommands() });
  assert.equal(copied.exitCode, 0, copied.stderr);
  assert.deepEqual(await readFuseFile(backing, "/source"), targetBytes);
  assert.deepEqual(await readFuseFile(backing, "/donor"), targetBytes);
});

for (const mode of ["faithful", "serialized", "replayed", "wrong-path"] as const) {
  test(`independent S3 ${mode} HEAD binds only a fresh corresponding query`, async () => {
    const store = new MockS3Client({ buckets: ["fixture"] });
    const transport = createS3Transport(store, store.capabilities);
    await store.putObject({ Bucket: "fixture", Key: "source", Body: sourceBytes });
    await store.putObject({ Bucket: "fixture", Key: "other", Body: targetBytes });
    let cached: S3HeadOutput | undefined;
    let replay = false;
    const remote = createS3FuseFileSystem({ bucket: "fixture", transport: { ...transport, headObject: async (input, options) => {
      if (input.Key !== "source") return transport.headObject(input, options);
      if (mode === "replayed" && replay) return cached!;
      const result = await transport.headObject(mode === "wrong-path" ? { ...input, Key: "other" } : input, options);
      cached = result;
      return mode === "serialized" ? { ...result } : result;
    } } });
    const memory = createMemoryFuseFileSystem(); await writeFuseFile(memory, "/target", targetBytes);
    if (mode === "replayed") { await statFusePath(remote, "/source"); replay = true; }
    const source = await resolveFusePath(remote, "/source"), target = await resolveFusePath(memory, "/target");
    try { assert.equal(await compareFuseInodes(remote, source.ino, memory, target.ino, {}), mode === "faithful" ? false : undefined); }
    finally { await source.forget(); await target.forget(); }
    assert.deepEqual(await readFuseFile(memory, "/target"), targetBytes);
  });
}
