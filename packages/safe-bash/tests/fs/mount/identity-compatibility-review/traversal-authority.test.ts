import { mkdirFusePath, setattrFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { accessFusePath, readFuseFile, readlinkFusePath, rmdirFusePath, removeFusePath, statFusePath, symlinkFusePath, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runCopy } from "../identity-authority-review/implementation/support.js";
import { FsError } from "../../../../src/contracts/errors.js";
import type { ErrnoCode } from "../../../../src/contracts/errors.js";

import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../../../src/fs/readonly/index.js";
import { openRealFuseFileSystem } from "../../../../src/fs/real/index.js";
import { createWebDavFuseFileSystem } from "../../../../src/fs/webdav/index.js";
import { MockDav } from "../../webdav/mock.js";
import { withLoopbackDav } from "../../webdav/property-fixture.js";

const bytes = new Uint8Array([0, 255, 13, 10, 128, 17]);
const prior = new Uint8Array([71, 85, 65, 82, 68]);

function wrapped(backend: FuseFileSystem, overrides: Partial<FuseFileSystem> = {}): FuseFileSystem {
  return new Proxy({} as FuseFileSystem, { get(_target, key) {
    if (Object.hasOwn(overrides, key)) return Reflect.get(overrides, key);
    const value: unknown = Reflect.get(backend, key);
    return typeof value === "function" ? value.bind(backend) : value;
  } });
}

function seed() {
  const service = new MockDav();
  service.files.set("/dir", null);
  service.files.set("/dir/source", bytes.slice());
  service.files.set("/dir/existing", prior.slice());
  return service;
}

function remote(service: MockDav) {
  return createWebDavFuseFileSystem({ baseUrl: "https://authority.invalid/dav/", fetch: service.fetch, timeoutMs: 2000 });
}

function rejection(code: ErrnoCode) {
  return (error: unknown) => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, code);
    return true;
  };
}

function dataCalls(backend: FuseFileSystem) {
  const calls: string[] = [];
  const filesystem = new Proxy(backend, { get(target, key) {
    const value: unknown = Reflect.get(target, key);
    if (typeof value !== "function") return value;
    return (...args: unknown[]) => {
      if (["open", "read", "write", "create", "publish", "rename", "unlink"].includes(String(key))) calls.push(String(key));
      return Reflect.apply(value, target, args);
    };
  } });
  return { filesystem, calls };
}

function methods(service: MockDav) {
  return service.requests.map(request => request.init.method);
}

test("missing permission capability preserves traversal support and actual denial beside a known-false sibling", async context => {
  const service = seed();
  const before = structuredClone(service.files);
  const backend = remote(service);
  let deny = false;
  const cause = new FsError("EACCES", { path: "/", syscall: "access" });
  const unknown = wrapped(backend, { async getattr(...args) {
    const { permissions: ignored, ...stat } = await backend.getattr(...args);
    return stat;
  }, async access(path, mode, options) {
    if (deny) throw cause;
    await backend.access(path, mode, options);
  } });
  const local = createMemoryFuseFileSystem();
  const filesystem = createMountFuseFileSystem([
    { path: "/", core: local, readOnly: false },
    { path: "/unknown", core: unknown, readOnly: false },
    { path: "/known", core: backend, readOnly: false },
  ]);
  assert.equal((await statFusePath(filesystem, "/unknown")).permissions, undefined);
  assert.equal((await statFusePath(filesystem, "/known/dir/source")).type, "file");
  await accessFusePath(filesystem, "/unknown/dir", 1);
  assert.ok(methods(service).every(method => method === "PROPFIND"));
  service.requests.length = 0;
  deny = true;
  const copied = await runCopy(filesystem, "/unknown/dir/source", "/new");
  assert.equal(copied.exitCode, 1);
  assert.match(copied.stderr, /EACCES/u);
  assert.ok(methods(service).every(method => method === "PROPFIND"));
  assert.deepEqual(new Map(service.files), before);
  assert.deepEqual(await readFuseDirectory(local, "/"), []);
  context.diagnostic(JSON.stringify({ case: context.name, expectedCode: "EACCES", methods: methods(service), unchanged: true }));
});

for (const kind of ["memory", "real"] as const) {
  test(`${kind} destination execute denial is checked before acquiring an authorized WebDAV source`, async context => {
    const root = kind === "real" ? await mkdtemp(fileURLToPath(new URL("./.real-compatibility-traversal-", import.meta.url))) : undefined;
    const local = root ? await openRealFuseFileSystem(root) : createMemoryFuseFileSystem();
    await mkdirFusePath(local, "/locked");
    await writeFuseFile(local, "/locked/existing", prior);
    await setattrFusePath(local, "/locked", { mode: 0o600 });
    context.after(async () => {
      await setattrFusePath(local, "/locked", { mode: 0o700 });
      await local.destroy();
      if (root) await rm(root, { recursive: true, force: true });
    });
    const service = seed();
    const before = structuredClone(service.files);
    const observed = dataCalls(local);
    const filesystem = createMountFuseFileSystem([
      { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
      { path: "/dav", core: remote(service), readOnly: false },
      { path: "/local", core: observed.filesystem, readOnly: false },
    ]);
    assert.equal((await statFusePath(filesystem, "/local")).permissions, true);
    await assert.rejects(accessFusePath(local, "/locked", 1), (error: unknown) => error instanceof FsError && error.code === "EACCES");
    const copied = await runCopy(filesystem, "/dav/dir/source", "/local/locked/new");
    assert.equal(copied.exitCode, 1); assert.match(copied.stderr, /EACCES/u);
    assert.deepEqual(observed.calls, []);
    assert.ok(methods(service).every(method => method === "PROPFIND"));
    assert.deepEqual(new Map(service.files), before);
    await setattrFusePath(local, "/locked", { mode: 0o700 });
    assert.deepEqual((await readFuseDirectory(local, "/locked")).map(e => new TextDecoder().decode(e.name)), ["existing"]);
    assert.deepEqual(await readFuseFile(local, "/locked/existing"), prior);
    context.diagnostic(JSON.stringify({ case: context.name, expectedCode: "EACCES", methods: methods(service), dataCalls: observed.calls, unchanged: true }));
  });
}

test("directory execute access survives an opaque readonly nested remote view without enabling writes", async context => {
  const service = seed();
  const before = structuredClone(service.files);
  const inner = createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/dav", core: remote(service), readOnly: false },
  ]);
  const filesystem = createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/view", core: wrapped(createReadOnlyFuseFileSystem(inner)), readOnly: false },
  ]);
  await accessFusePath(filesystem, "/view/dav/dir", 0);
  await accessFusePath(filesystem, "/view/dav/dir", 1);
  for (const mode of [2, 3, 6, 7]) await assert.rejects(accessFusePath(filesystem, "/view/dav/dir", mode), rejection("EROFS"));
  assert.deepEqual(new Map(service.files), before);
  assert.ok(methods(service).every(method => method === "PROPFIND"));
  context.diagnostic(JSON.stringify({ case: context.name, expectedCode: "EROFS", methods: methods(service), unchanged: true }));
});

for (const status of [401, 403]) {
  test(`real HTTP ${status} on the second directory authorization probe prevents source acquisition and publication`, { timeout: 5000 }, async context => {
    const service = seed();
    const before = structuredClone(service.files);
    const local = createMemoryFuseFileSystem();
    await writeFuseFile(local, "/source", bytes);
    const observed = dataCalls(local);
    const requests: { method: string; path: string; status: number }[] = [];
    let directoryVisits = 0;
    await withLoopbackDav(async (url, init) => {
      const path = new URL(url).pathname.replace(/\/$/, "");
      const deny = init.method === "PROPFIND" && path === "/dav/dir" && ++directoryVisits === 2;
      const response = deny ? new Response(null, { status }) : await service.fetch(url, init);
      requests.push({ method: init.method!, path, status: response.status });
      return response;
    }, async baseUrl => {
      const backend = createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch, timeoutMs: 2000 });
      const filesystem = createMountFuseFileSystem([
        { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
        { path: "/dav", core: backend, readOnly: false },
        { path: "/local", core: observed.filesystem, readOnly: false },
      ]);
      const source = status === 401 ? "/dav/dir/source" : "/local/source";
      const destination = status === 401 ? "/local/new" : "/dav/dir/new";
      const copied = await runCopy(filesystem, source, destination);
      assert.equal(copied.exitCode, 1); assert.match(copied.stderr, /EACCES/u);
    });
    assert.equal(directoryVisits, 2);
    assert.deepEqual(requests.filter(request => request.path === "/dav/dir").map(request => request.status), [207, status]);
    assert.ok(requests.every(request => request.method === "PROPFIND"));
    assert.deepEqual(observed.calls, []);
    assert.deepEqual(new Map(service.files), before);
    assert.deepEqual((await readFuseDirectory(local, "/")).map(e => new TextDecoder().decode(e.name)), ["source"]);
    assert.deepEqual(await readFuseFile(local, "/source"), bytes);
    context.diagnostic(JSON.stringify({ case: context.name, expectedCode: "EACCES", requests, dataCalls: observed.calls, unchanged: true }));
  });
}

test("cancellation during repeated remote authorization retains the exact errno-bearing cause", { timeout: 4000 }, async context => {
  const service = seed();
  const before = structuredClone(service.files);
  const controller = new AbortController();
  const reason = new FsError("ENOENT", { message: "abort sentinel is not a missing directory" });
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  let captured: AbortSignal | null | undefined;
  let directoryVisits = 0;
  const requests: string[] = [];
  const backend = createWebDavFuseFileSystem({ baseUrl: "https://authority.invalid/dav/", timeoutMs: 2000, fetch: async (url, init) => {
    requests.push(init.method!);
    if (new URL(url).pathname.replace(/\/$/, "") === "/dav/dir" && ++directoryVisits === 2) {
      captured = init.signal;
      entered();
      return new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
      });
    }
    return service.fetch(url, init);
  } });
  const local = createMemoryFuseFileSystem();
  const filesystem = createMountFuseFileSystem([
    { path: "/", core: local, readOnly: false },
    { path: "/dav", core: backend, readOnly: false },
  ]);
  const result = runCopy(filesystem, "/dav/dir/source", "/new", controller.signal).then(
    () => assert.fail("cancelled authorization must not publish a copy"), (error: unknown) => error,
  );
  await waiting;
  controller.abort(reason);
  const error = await result;
  assert.equal(error, reason);
  assert.equal(captured?.reason, reason);
  const count = requests.length;
  await assert.rejects(runCopy(filesystem, "/dav/dir/source", "/new", controller.signal), caught => caught === reason);
  assert.equal(requests.length, count);
  assert.ok(requests.every(method => method === "PROPFIND"));
  assert.deepEqual(new Map(service.files), before);
  assert.deepEqual(await readFuseDirectory(local, "/"), []);
  context.diagnostic(JSON.stringify({ case: context.name, expectedCode: "ECANCELED", exactCause: true, exactPreabortReason: true, methods: requests, unchanged: true }));
});

for (const operation of ["symlink-copy", "hidden-mount-removal"] as const) {
  test(`opaque permissions-false composite keeps its ${operation} boundary`, async context => {
    const service = seed();
    const before = structuredClone(service.files);
    const backing = createMemoryFuseFileSystem();
    await symlinkFusePath(backing, "dav/dir/source", "/jump");
    const inner = createMountFuseFileSystem([
      { path: "/", core: backing, readOnly: false },
      { path: "/dav", core: remote(service), readOnly: false },
    ]);
    assert.equal((await statFusePath(inner, "/dav")).permissions, false);
    const outerRoot = createMemoryFuseFileSystem();
    const view = operation === "symlink-copy" ? createReadOnlyFuseFileSystem(inner) : inner;
    let linkReads = 0;
    const opaqueView = wrapped(view, {
      async getattr(...args) { return { ...await view.getattr(...args), permissions: false }; },
      async readlink(...args) { linkReads++; return view.readlink(...args); },
    });
    assert.equal((await opaqueView.getattr(opaqueView.root)).permissions, false);
    const filesystem = createMountFuseFileSystem([
      { path: "/", core: outerRoot, readOnly: false },
      { path: "/view", core: opaqueView, readOnly: false },
    ]);
    assert.deepEqual(await readFuseFile(filesystem, "/view/dav/dir/source"), bytes);
    service.requests.length = 0;
    if (operation === "symlink-copy") {
      const copied = await runCopy(filesystem, "/view/jump", "/leaked");
      assert.equal(copied.exitCode, 1); assert.match(copied.stderr, /EACCES/u);
      assert.ok(linkReads > 0);
    } else {
      await assert.rejects(rmdirFusePath(filesystem, "/view/dav"), rejection("EBUSY"));
      await assert.rejects(removeFusePath(filesystem, "/view/dav", { recursive: true }), rejection("EBUSY"));
    }
    assert.ok(methods(service).every(method => method === "PROPFIND"), methods(service).join(", "));
    assert.deepEqual(new Map(service.files), before);
    assert.deepEqual(await readFuseDirectory(outerRoot, "/"), []);
    assert.equal(await readlinkFusePath(backing, "/jump"), "dav/dir/source");
    context.diagnostic(JSON.stringify({ case: context.name, expectedCode: operation === "symlink-copy" ? "EACCES" : "EBUSY", methods: methods(service), linkReads, opaque: true, unchanged: true }));
  });
}
