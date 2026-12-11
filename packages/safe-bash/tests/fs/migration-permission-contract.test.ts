import { readFuseDirectory, type FuseStat } from "@poe-code/safe-fs/runtime-core";
import { standardCommands } from "../../src/commands/index.js";
import { accessFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import * as canonical from "@poe-code/safe-fs";
import { FsError, createMemoryFuseFileSystem, createWebDavFuseFileSystem, Shell, createMountFuseFileSystem, createReadOnlyFuseFileSystem } from "../../src/index.js";
import { MockDav } from "./webdav/mock.js";

const payload = new Uint8Array([0, 255, 13, 10, 128, 17]);

function fixture() {
  const service = new MockDav();
  service.files.set("/dir", null);
  service.files.set("/dir/source", payload.slice());
  const remote = createWebDavFuseFileSystem({ baseUrl: "https://authority.invalid/dav/", fetch: service.fetch });
  return { service, remote };
}

function rejectingOpaque(backend: FuseFileSystem, calls: number[]): FuseFileSystem {
  function opaque(stat: FuseStat) {
    const { permissions: ignored, ...rest } = stat;
    return rest;
  }
  return {
    ...backend,
    async getattr(...args) { return opaque(await backend.getattr(...args)); },
    async lookup(...args) {
      const entry = await backend.lookup(...args);
      return { ...entry, attr: opaque(entry.attr) };
    },
    async access(ino, mode, options) {
      calls.push(mode);
      if ((mode & 1) !== 0) throw new FsError("ENOTSUP", { syscall: "access" });
      await backend.access(ino, mode, options);
    },
  };
}

test("shell facades and the installed canonical adapter share error and constructor identity", () => {
  assert.equal(FsError, canonical.FsError);
  assert.equal(createMemoryFuseFileSystem, canonical.createMemoryFuseFileSystem);
  assert.equal(createWebDavFuseFileSystem, canonical.createWebDavFuseFileSystem);
});

test("opaque unknown permission backend rejects lookup authority before any copy effects", async () => {
  const { service, remote } = fixture();
  const before = structuredClone(service.files);
  const calls: number[] = [];
  const local = createMemoryFuseFileSystem();
  const opaque = rejectingOpaque(remote, calls);
  let lookups = 0;
  opaque.lookup = async () => {
    lookups++;
    throw new FsError("ENOTSUP", { syscall: "lookup" });
  };
  const filesystem = createMountFuseFileSystem([{path:'/',core:local,readOnly:false},{path:"/unknown",core:opaque,readOnly:false},{path:"/known",core:remote,readOnly:false}]);
  const unknown = await filesystem.lookup(filesystem.root, new TextEncoder().encode("unknown"));
  try { assert.equal(unknown.attr.permissions, undefined); } finally { await filesystem.forget(unknown.ino, 1); }
  assert.equal((await statFusePath(filesystem, "/known/dir/source")).type, "file");
  service.requests.length = 0;
  const shell = new Shell({ fs: filesystem }).use(standardCommands());
  try {
    const result = await shell.exec("cp /unknown/dir/source /new");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTSUP/);
    assert.match(result.stderr, /\/unknown\/dir\/source/);
  } finally { await shell.dispose(); }
  assert.ok(lookups > 0);
  assert.deepEqual(calls, []);
  assert.ok(service.requests.every(request => request.init.method === "PROPFIND"));
  assert.deepEqual(service.files, before);
  assert.deepEqual(await readFuseDirectory(local, "/"), []);
});

test("nested readonly opaque rejection remains unsupported without data effects", async () => {
  const { service, remote } = fixture();
  const before = structuredClone(service.files);
  const calls: number[] = [];
  const inner = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/dav",core:rejectingOpaque(remote, calls),readOnly:false}]);
  const outer = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/view",core:createReadOnlyFuseFileSystem(inner),readOnly:false}]);
  await assert.rejects(accessFusePath(outer, "/view/dav/dir", 1), error => error instanceof FsError && error.code === "ENOTSUP");
  assert.ok(calls.some(mode => mode === 1));
  assert.ok(calls.every(mode => mode === 0 || mode === 1));
  assert.ok(service.requests.every(request => request.init.method === "PROPFIND"));
  assert.deepEqual(service.files, before);
});

test("WebDAV permits virtual directory traversal, not file execution or write permission claims", async () => {
  const { service, remote } = fixture();
  const before = structuredClone(service.files);
  assert.equal((await remote.getattr(remote.root)).permissions, false);
  for (const filesystem of [remote, createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/dav",core:remote,readOnly:false}])]) {
    const prefix = filesystem === remote ? "" : "/dav";
    await accessFusePath(filesystem, `${prefix}/dir`, 1);
    await assert.rejects(accessFusePath(filesystem, `${prefix}/dir/source`, 1), error => error instanceof FsError && error.code === "ENOTSUP");
    for (const mode of [2, 3, 6, 7]) await assert.rejects(accessFusePath(filesystem, `${prefix}/dir`, mode), error => error instanceof FsError && error.code === "ENOTSUP");
  }
  assert.ok(service.requests.every(request => request.init.method === "PROPFIND"));
  assert.deepEqual(service.files, before);
});

test("explicit access then plain or readonly cd uses only metadata requests without GET or mutations", async () => {
  for (const readOnly of [false, true]) {
    const { service, remote } = fixture();
    const before = structuredClone(service.files);
    const filesystem = readOnly ? createReadOnlyFuseFileSystem(remote) : remote;
    await accessFusePath(filesystem, "/dir", 1);
    const shell = new Shell({ fs: filesystem, cwd: "/", env: { HOME: "/", PATH: "" } });
    try {
      const result = await shell.exec("cd /dir; pwd");
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "/dir\n", ""]);
      assert.ok(service.requests.length > 0);
      assert.ok(service.requests.every(request => request.init.method === "PROPFIND" && request.headers.get("Depth") === "0"));
      assert.ok(service.requests.every(request => ["/dav/", "/dav/dir"].includes(new URL(request.url).pathname)));
      assert.deepEqual(service.files, before);
    } finally { await shell.dispose(); }
  }
});
