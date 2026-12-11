import { mkdirFusePath, setattrFusePath, readFuseFileStream, accessFusePath, readFuseFile, removeFusePath, statFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { zstdCommands } from "../../../src/commands/zstd/index.js";
import { standardCommands } from "../../../src/commands/index.js";
import { FsError } from "../../../src/contracts/errors.js";
import type { ErrnoCode } from "../../../src/contracts/errors.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { openRealFuseFileSystem } from "../../../src/fs/real/index.js";
import { createWebDavFuseFileSystem } from "../../../src/fs/webdav/index.js";
import { Shell } from "../../../src/shell/index.js";
import { MockDav } from "../webdav/mock.js";
import { withLoopbackDav } from "../webdav/property-fixture.js";

const bytes = new Uint8Array([0, 255, 128, 13, 10, 65, 0]);
const prior = new Uint8Array([79, 76, 68]);

function rejected(code: ErrnoCode) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, code);
    return true;
  };
}

function seeded() {
  const mock = new MockDav();
  mock.files.set("/dir", null);
  mock.files.set("/dir/source", bytes.slice());
  mock.files.set("/dir/existing", prior.slice());
  mock.files.set("/sentinel", prior.slice());
  return mock;
}

function mounted(remote: FuseFileSystem) {
  return createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/dav",core:remote,readOnly:false}]);
}

function wrapped(base: FuseFileSystem, overrides: Partial<FuseFileSystem>): FuseFileSystem {
  return new Proxy(base, { get(target, key) {
    if (Object.hasOwn(overrides, key)) return Reflect.get(overrides, key);
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

test("WebDAV loopback preserves Shell copy admission, direct copy and same-mount rename", async context => {
  const mock = seeded();
  await withLoopbackDav(mock.fetch, async baseUrl => {
    const remote = createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch, requestStreamSupport: true });
    const fs = mounted(remote);
    const shell = new Shell({ fs }).use(standardCommands());
    context.after(() => shell.dispose());
    assert.equal((await statFusePath(fs, "/dav/dir/source")).size, BigInt(bytes.length));
    assert.deepEqual(await readFuseFile(fs, "/dav/dir/source"), bytes);
    const offset = mock.requests.length;
    const copy = await shell.exec("cp /dav/dir/source /dav/dir/new");
    assert.equal(copy.exitCode, 0, copy.stderr);
    assert.equal(copy.stdout, "");
    assert.equal(copy.stderr, "");
    assert.ok(mock.requests.slice(offset).some(request => request.init.method === "GET"));
    assert.deepEqual(mock.files.get("/dir/new"), bytes);
    await removeFusePath(fs, "/dav/dir/new");
    await writeFuseFile(fs, "/dav/dir/new", readFuseFileStream(fs, "/dav/dir/source"), { flag: "wx" });
    assert.deepEqual(mock.files.get("/dir/new"), bytes);
    const move = await shell.exec("mv /dav/dir/new /dav/dir/existing");
    assert.equal(move.exitCode, 0, move.stderr);
    assert.equal(move.stdout, "");
    assert.equal(move.stderr, "");
    assert.deepEqual(new Map(mock.files), new Map([
      ["/", null], ["/dir", null], ["/dir/source", bytes], ["/dir/existing", bytes], ["/sentinel", prior],
    ]));
    const copies = mock.requests.filter(request => request.init.method === "COPY");
    assert.equal(copies.length, 0);
    assert.ok(mock.requests.some(request => request.init.method === "PUT" && request.headers.get("If-None-Match") === "*"));
    assert.ok(mock.requests.some(request => request.init.method === "MOVE"));
    assert.equal(mock.locks.size, 0);
    assert.equal((await statFusePath(remote, "/dir/source")).permissions, false);
  });
});

for (const existing of [false, true]) {
  test(`WebDAV mounted writes ${existing ? "existing" : "missing"} file after server authorization`, async () => {
    const mock = seeded();
    const remote = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch });
    const fs = mounted(remote);
    const path = existing ? "/dav/dir/existing" : "/dav/dir/new";
    await writeFuseFile(fs, path, bytes, { flag: existing ? "w" : "wx" });
    assert.deepEqual(await readFuseFile(fs, path), bytes);
    assert.deepEqual(mock.files.get("/dir/source"), bytes);
    assert.deepEqual(mock.files.get("/sentinel"), prior);
    const write = mock.requests.find(request => request.init.method === "PUT");
    assert.ok(write);
    assert.equal(write.headers.get("If-None-Match"), existing ? null : "*");
    if (existing) assert.ok(write.headers.get("If-Match"));
    assert.deepEqual(mock.files.get(existing ? "/dir/existing" : "/dir/new"), bytes);
  });
}

for (const [method, path, existing] of [
  ["PROPFIND", "/dav/dir/source", true], ["GET", "/dav/dir/source", true],
  ["PUT", "/dav/dir/new", false], ["PUT", "/dav/dir/existing", true],
] as const) {
  test(`WebDAV mounted ${method} denial, target ${existing ? "existing" : "missing"}, preserves exact backing state`, async () => {
    const mock = seeded();
    const before = structuredClone(mock.files);
    const requests: string[] = [];
    await withLoopbackDav(async (url, init) => {
      requests.push(init.method!);
      if (init.method === method && (method !== "PROPFIND" || new URL(url).pathname.replace(/\/$/, "") === "/dav/dir")) {
        return new Response(null, { status: 403 });
      }
      return mock.fetch(url, init);
    }, async baseUrl => {
      const fs = mounted(createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch, requestStreamSupport: true }));
      await assert.rejects(method === "PUT" ? writeFuseFile(fs, path, bytes) : readFuseFile(fs, path), rejected("EACCES"));
      assert.ok(requests.includes(method));
      assert.deepEqual(new Map(mock.files), before);
      if (method !== "PUT") assert.ok(requests.every(value => ["PROPFIND", "GET"].includes(value)));
    });
  });
}

test("WebDAV mounted missing ancestors and file ancestors preserve typed errors without writes", async () => {
  const mock = seeded();
  const fs = mounted(createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch }));
  const before = structuredClone(mock.files);
  await assert.rejects(writeFuseFile(fs, "/dav/missing/child", bytes), rejected("ENOENT"));
  await assert.rejects(writeFuseFile(fs, "/dav/dir/source/child", bytes), rejected("ENOTDIR"));
  assert.deepEqual(new Map(mock.files), before);
  assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
});

test("WebDAV mounted copy uses retained bytes and preserves a denied destination", async context => {
  const mock = seeded();
  const before = structuredClone(mock.files);
  let denyWrite = false, denied = 0;
  await withLoopbackDav(async (url, init) => {
    if (denyWrite && init.method === "PUT") { denied++; return new Response(null, { status: 403 }); }
    return mock.fetch(url, init);
  }, async baseUrl => {
    const fs = mounted(createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch, requestStreamSupport: true }));
    const shell = new Shell({ fs }).use(standardCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec("cp /dav/dir/source /dav/dir/new");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(denied, 0);
    assert.deepEqual(mock.files.get("/dir/new"), bytes);
    assert.ok(mock.requests.some(request => request.init.method === "GET"));
    await removeFusePath(fs, "/dav/dir/new");
    assert.deepEqual(new Map(mock.files), before);
    denyWrite = true;
    await assert.rejects(writeFuseFile(fs, "/dav/dir/new", readFuseFileStream(fs, "/dav/dir/source"), { flag: "wx" }), rejected("EACCES"));
    assert.equal(denied, 1);
    assert.deepEqual(new Map(mock.files), before);
    assert.equal(mock.locks.size, 0);
  });
});

test("WebDAV directory execute access permits traversal without claiming write permission support", async () => {
  const mock = seeded();
  const fs = mounted(createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch }));
  await accessFusePath(fs, "/dav/dir", 0);
  await accessFusePath(fs, "/dav/dir", 1);
  assert.equal((await statFusePath(fs, "/dav/dir")).permissions, false);
  for (const mode of [2, 3, 6, 7]) await assert.rejects(accessFusePath(fs, "/dav/dir", mode), rejected("ENOTSUP"));
  assert.deepEqual(mock.files.get("/dir/source"), bytes);
  assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
});

for (const code of ["EACCES", "ENOTSUP"] as const) {
  test(`required lookup propagates ${code}, not an error-based fallback`, async () => {
    const mock = seeded();
    const remote = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch });
    const failure = new FsError(code, { path: "/", syscall: "lookup" });
    const names: string[] = [];
    const fs = mounted(wrapped(remote, { async lookup(_parent, name) { names.push(new TextDecoder().decode(name)); throw failure; } }));
    await assert.rejects(readFuseFile(fs, "/dav/dir/source"), error => {
      rejected(code)(error);
      assert.ok(error instanceof FsError);
      assert.equal(error.path, "/dav");
      assert.equal(error.cause, failure);
      return true;
    });
    assert.deepEqual(names, ["dir"]);
    assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
  });
}

for (const permissions of [true, undefined]) {
  test(`mixed mount retains read authority for permissions=${permissions}`, async () => {
    const local = createMemoryFuseFileSystem();
    await writeFuseFile(local, "/file", bytes);
    const calls: string[] = [];
    const backend = wrapped(local, {
      async getattr(...args) {
        const { permissions: ignored, ...stat } = await local.getattr(...args);
        return permissions === undefined ? stat : { ...stat, permissions };
      },
      async lookup() { calls.push("lookup"); throw new FsError("EACCES"); },
      async readChild() { calls.push("readChild"); throw new FsError("EACCES"); },
    });
    const remote = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: seeded().fetch });
    const fs = createMountFuseFileSystem([{path:'/',core:backend,readOnly:false},{path:"/dav",core:remote,readOnly:false}]);
    assert.equal((await fs.getattr(fs.root)).permissions, permissions);
    await assert.rejects(readFuseFile(fs, "/file"), rejected("EACCES"));
    assert.equal(calls.length, 1);
    assert.ok(calls[0] === "lookup" || calls[0] === "readChild");
    assert.deepEqual(await readFuseFile(local, "/file"), bytes);
  });
}

for (const kind of ["memory", "real"] as const) {
  test(`${kind} actual directory execute denial survives a mixed WebDAV mount`, async context => {
    const root = kind === "real" ? await mkdtemp(join(tmpdir(), "mount-execute-")) : undefined;
    const local = root ? await openRealFuseFileSystem(root) : createMemoryFuseFileSystem();
    await mkdirFusePath(local, "/blocked");
    await writeFuseFile(local, "/blocked/file", bytes);
    await setattrFusePath(local, "/blocked", { mode: 0o600 });
    context.after(async () => {
      await setattrFusePath(local, "/blocked", { mode: 0o700 });
      await local.destroy();
      if (root) await rm(root, { recursive: true, force: true });
    });
    const fs = createMountFuseFileSystem([{path:'/',core:local,readOnly:false},{path:"/dav",core:createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: seeded().fetch }),readOnly:false}]);
    await assert.rejects(accessFusePath(local, "/blocked", 1), error => error instanceof FsError && error.code === "EACCES");
    await assert.rejects(readFuseFile(fs, "/blocked/file"), rejected("EACCES"));
    await setattrFusePath(local, "/blocked", { mode: 0o700 });
    assert.deepEqual(await readFuseFile(local, "/blocked/file"), bytes);
  });
}

test("WebDAV traversal pre-abort retains caller reason and issues no request", async () => {
  const mock = seeded();
  const fs = mounted(createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch }));
  const reason = new FsError("ENOENT", { message: "caller abort, not missing target" });
  await assert.rejects(readFuseFile(fs, "/dav/dir/source", { signal: AbortSignal.abort(reason) }), error => error === reason);
  assert.equal(mock.requests.length, 0);
});

test("WebDAV traversal in-flight cancellation propagates into the authorization request", { timeout: 3000 }, async () => {
  const mock = seeded();
  const before = structuredClone(mock.files);
  const controller = new AbortController();
  let calls = 0;
  let captured: AbortSignal | null | undefined;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const remote = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => {
    if (++calls !== 2) return mock.fetch(url, init);
    captured = init.signal;
    entered();
    return new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
  } });
  const fs = mounted(remote);
  const reason = new Error("stop authorization");
  const operation = assert.rejects(readFuseFile(fs, "/dav/dir/source", { signal: controller.signal }), error => error === reason);
  await waiting;
  controller.abort(reason);
  await operation;
  assert.equal(captured?.aborted, true);
  assert.equal(calls, 2);
  assert.deepEqual(new Map(mock.files), before);
});

for (const abort of [false, true]) test(`native WebDAV nested move refuses unguarded source removal before publication; abort=${abort}`, async () => {
  const mock = seeded();
  const remote = mock.createIsolatedFileSystem({ baseUrl: "https://example.test/dav/" });
  const local = createMemoryFuseFileSystem();
  await writeFuseFile(local, "/target", prior);
  const fs = createMountFuseFileSystem([{path:'/',core:local,readOnly:false},{path:"/dav",core:remote,readOnly:false}]);
  const controller = new AbortController();
  if (abort) {
    const native = remote, lookup = native.lookup.bind(native);
    native.lookup = async (...args) => {
      const entry = await lookup(...args);
      if (new TextDecoder().decode(args[1]) === "source") controller.abort(false);
      return entry;
    };
  }
  const shell = new Shell({ fs }).use(standardCommands());
  const before = structuredClone(mock.files);
  try {
    const execution = shell.exec("mv /dav/dir/source /target", { signal: controller.signal });
    if (abort) await assert.rejects(execution, error => error === false);
    else {
      const result = await execution;
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "mv: ENOTSUP: conditional source removal unavailable '/dav/dir/source'\n");
    }
    assert.ok(mock.requests.every(request => ["HEAD", "PROPFIND", "OPTIONS"].includes(request.init.method ?? "GET")));
    assert.deepEqual(new Map(mock.files), before);
    assert.deepEqual(await readFuseFile(local, "/target"), prior);
  } finally { await shell.dispose(); }
});

test("native WebDAV root source move preserves conditional removal through a mount", async () => {
  const mock = seeded();
  mock.files.set("/source", bytes.slice());
  const remote = mock.createIsolatedFileSystem({ baseUrl: "https://example.test/dav/" });
  const local = createMemoryFuseFileSystem();
  await writeFuseFile(local, "/target", prior);
  const fs = createMountFuseFileSystem([{path:'/',core:local,readOnly:false},{path:"/dav",core:remote,readOnly:false}]);
  const shell = new Shell({ fs }).use(standardCommands());
  try {
    const result = await shell.exec("mv /dav/source /target");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(local, "/target"), bytes);
    assert.equal(mock.files.has("/source"), false);
    const removal = mock.requests.find(request => request.init.method === "DELETE");
    assert.ok(removal);
    assert.ok(new Headers(removal.init.headers).has("if-match"));
  } finally { await shell.dispose(); }
});

test("compression refuses nested WebDAV source removal before publishing a separate output", async () => {
  const mock = seeded();
  const remote = mock.createIsolatedFileSystem({ baseUrl: "https://example.test/dav/" });
  const local = createMemoryFuseFileSystem();
  await writeFuseFile(local, "/target", prior);
  const fs = createMountFuseFileSystem([{path:'/',core:local,readOnly:false},{path:"/dav",core:remote,readOnly:false}]);
  const shell = new Shell({ fs }).use(standardCommands()).use(zstdCommands());
  try {
    const result = await shell.exec("zstd --rm -f -o /target /dav/dir/source");
    assert.equal(result.exitCode, 1);
    assert.deepEqual(await readFuseFile(local, "/target"), prior);
    assert.match(result.stderr, /conditional source removal unavailable/u);
    assert.ok(mock.requests.every(request => ["HEAD", "PROPFIND", "OPTIONS"].includes(request.init.method ?? "GET")));
    assert.deepEqual(await readFuseFile(local, "/target"), prior);
    assert.deepEqual(mock.files.get("/dir/source"), bytes);
  } finally { await shell.dispose(); }
});
