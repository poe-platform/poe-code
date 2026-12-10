import { accessFusePath, readFuseFile, removeFusePath, statFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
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
import { createRealFuseFileSystem } from "../../../src/fs/real/index.js";
import { createWebDavFuseFileSystem } from "../../../src/fs/webdav/index.js";
import { Shell } from "../../../src/shell/index.js";
import { MockDav } from "../webdav/mock.js";
import { withLoopbackDav } from "../webdav/property-fixture.js";

const bytes = new Uint8Array([0, 255, 128, 13, 10, 65, 0]);
const prior = new Uint8Array([79, 76, 68]);

function rejected(code: ErrnoCode, path: string) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, code);
    assert.equal(error.path, path);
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
    const remote = createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch });
    const fs = mounted(remote);
    const shell = new Shell({ fs: fs }).use(standardCommands());
    context.after(() => shell.dispose());
    assert.equal((await statFusePath(fs, "/dav/dir/source")).size, bytes.length);
    assert.deepEqual(await readFuseFile(fs, "/dav/dir/source"), bytes);
    const offset = mock.requests.length;
    const copy = await shell.exec("cp /dav/dir/source /dav/dir/new");
    assert.equal(copy.exitCode, 0, copy.stderr);
    assert.equal(copy.stdout, "");
    assert.equal(copy.stderr, "");
    assert.ok(mock.requests.slice(offset).some(request => request.init.method === "GET"));
    assert.deepEqual(mock.files.get("/dir/new"), bytes);
    await removeFusePath(fs, "/dav/dir/new");
    await fs.copyFile("/dav/dir/source", "/dav/dir/new", { exclusive: true });
    assert.deepEqual(mock.files.get("/dir/new"), bytes);
    const move = await shell.exec("mv /dav/dir/new /dav/dir/existing");
    assert.equal(move.exitCode, 0, move.stderr);
    assert.equal(move.stdout, "");
    assert.equal(move.stderr, "");
    assert.deepEqual(mock.files, new Map([
      ["/", null], ["/dir", null], ["/dir/source", bytes], ["/dir/existing", bytes], ["/sentinel", prior],
    ]));
    const copies = mock.requests.filter(request => request.init.method === "COPY");
    assert.equal(copies.length, 1);
    assert.equal(copies[0]!.headers.get("Overwrite"), "F");
    assert.ok(mock.requests.some(request => request.init.method === "MOVE"));
    assert.equal(mock.locks.size, 0);
    assert.equal(remote.capabilities.permissions, false);
    assert.equal((await statFusePath(remote, "/dir/source")).identityScope, undefined);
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
    assert.equal(write.headers.get("If-Match"), null);
    assert.deepEqual(new Uint8Array(await new Response(write.init.body).arrayBuffer()), bytes);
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
      const fs = mounted(createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch }));
      await assert.rejects(method === "PUT" ? writeFuseFile(fs, path, bytes) : readFuseFile(fs, path), rejected("EACCES", path));
      assert.ok(requests.includes(method));
      assert.deepEqual(mock.files, before);
      if (method !== "PUT") assert.ok(requests.every(value => ["PROPFIND", "GET"].includes(value)));
    });
  });
}

test("WebDAV mounted missing ancestors and file ancestors preserve typed errors without writes", async () => {
  const mock = seeded();
  const fs = mounted(createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch }));
  const before = structuredClone(mock.files);
  await assert.rejects(writeFuseFile(fs, "/dav/missing/child", bytes), rejected("ENOENT", "/dav/missing/child"));
  await assert.rejects(writeFuseFile(fs, "/dav/dir/source/child", bytes), rejected("ENOTDIR", "/dav/dir/source/child"));
  assert.deepEqual(mock.files, before);
  assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
});

test("WebDAV mounted cp uses retained bytes while direct COPY propagates server denial", async context => {
  const mock = seeded();
  const before = structuredClone(mock.files);
  let denied = 0;
  await withLoopbackDav(async (url, init) => {
    if (init.method === "COPY") { denied++; return new Response(null, { status: 403 }); }
    return mock.fetch(url, init);
  }, async baseUrl => {
    const fs = mounted(createWebDavFuseFileSystem({ baseUrl, fetch: globalThis.fetch }));
    const shell = new Shell({ fs: fs }).use(standardCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec("cp /dav/dir/source /dav/dir/new");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(denied, 0);
    assert.deepEqual(mock.files.get("/dir/new"), bytes);
    assert.ok(mock.requests.some(request => request.init.method === "GET"));
    await removeFusePath(fs, "/dav/dir/new");
    assert.deepEqual(mock.files, before);
    await assert.rejects(fs.copyFile("/dav/dir/source", "/dav/dir/new", { exclusive: true }), rejected("EACCES", "/dav/dir/source"));
    assert.equal(denied, 1);
    assert.deepEqual(mock.files, before);
    assert.equal(mock.locks.size, 0);
  });
});

test("WebDAV directory execute access permits traversal without claiming write permission support", async () => {
  const mock = seeded();
  const fs = mounted(createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch }));
  await accessFusePath(fs, "/dav/dir", 0);
  await accessFusePath(fs, "/dav/dir", 1);
  assert.equal(fs.capabilities.permissions, undefined);
  for (const mode of [2, 3, 6, 7]) await assert.rejects(accessFusePath(fs, "/dav/dir", mode), rejected("ENOTSUP", "/dav/dir"));
  assert.deepEqual(mock.files.get("/dir/source"), bytes);
  assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
});

for (const code of ["EACCES", "ENOTSUP"] as const) {
  test(`explicit non-permission traversal propagates ${code}, not an error-based fallback`, async () => {
    const mock = seeded();
    const remote = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch });
    const failure = new FsError(code, { path: "/", syscall: "access" });
    const modes: number[] = [];
    const fs = mounted(wrapped(remote, { async access(_path, mode = 0) { modes.push(mode); throw failure; } }));
    await assert.rejects(readFuseFile(fs, "/dav/dir/source"), error => {
      rejected(code, "/dav/dir/source")(error);
      assert.ok(error instanceof FsError);
      assert.equal(error.cause, failure);
      return true;
    });
    assert.deepEqual(modes, [0]);
    assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
  });
}

for (const permissions of [true, undefined]) {
  test(`mixed mount retains execute probe for permissions=${permissions}`, async () => {
    const local = createMemoryFuseFileSystem();
    await writeFuseFile(local, "/file", bytes);
    const modes: number[] = [];
    const backend = wrapped(local, {
      capabilities: permissions === undefined ? {} : { permissions },
      async access(_path, mode = 0) { modes.push(mode); throw new FsError("EACCES"); },
    });
    const remote = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: seeded().fetch });
    const fs = createMountFuseFileSystem([{path:'/',core:backend,readOnly:false},{path:"/dav",core:remote,readOnly:false}]);
    assert.equal(fs.capabilities.permissions, undefined);
    await assert.rejects(readFuseFile(fs, "/file"), rejected("EACCES", "/file"));
    assert.deepEqual(modes, [1]);
    assert.deepEqual(await readFuseFile(local, "/file"), bytes);
  });
}

for (const kind of ["memory", "real"] as const) {
  test(`${kind} actual directory execute denial survives a mixed WebDAV mount`, async context => {
    const root = kind === "real" ? await mkdtemp(join(tmpdir(), "mount-execute-")) : undefined;
    const local = root ? await createRealFuseFileSystem({ root }) : createMemoryFuseFileSystem();
    await local.mkdir("/blocked");
    await local.writeFile("/blocked/file", bytes);
    await local.chmod("/blocked", 0o600);
    context.after(async () => {
      await local.chmod("/blocked", 0o700);
      if (root) await rm(root, { recursive: true, force: true });
    });
    const fs = createMountFuseFileSystem([{path:'/',core:local,readOnly:false},{path:"/dav",core:createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: seeded().fetch }),readOnly:false}]);
    await assert.rejects(local.access("/blocked", 1), error => error instanceof FsError && error.code === "EACCES");
    await assert.rejects(readFuseFile(fs, "/blocked/file"), rejected("EACCES", "/blocked/file"));
    await local.chmod("/blocked", 0o700);
    assert.deepEqual(await local.readFile("/blocked/file"), bytes);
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
  const operation = assert.rejects(readFuseFile(fs, "/dav/dir/source", { signal: controller.signal }), rejected("ECANCELED", "/dav/dir/source"));
  await waiting;
  controller.abort(new Error("stop authorization"));
  await operation;
  assert.equal(captured?.aborted, true);
  assert.equal(calls, 2);
  assert.deepEqual(mock.files, before);
});

for (const abort of [false, true]) test(`native WebDAV nested move refuses unguarded source removal before publication; abort=${abort}`, async () => {
  const mock = seeded();
  const remote = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch });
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
  const shell = new Shell({ fs: fs }).use(standardCommands());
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
    assert.deepEqual(mock.files, before);
    assert.deepEqual(await readFuseFile(local, "/target"), prior);
  } finally { await shell.dispose(); }
});

test("native WebDAV root source move preserves conditional removal through a mount", async () => {
  const mock = seeded();
  mock.files.set("/source", bytes.slice());
  const remote = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch });
  const local = createMemoryFuseFileSystem();
  await writeFuseFile(local, "/target", prior);
  const fs = createMountFuseFileSystem([{path:'/',core:local,readOnly:false},{path:"/dav",core:remote,readOnly:false}]);
  const shell = new Shell({ fs: fs }).use(standardCommands());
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
  const remote = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch });
  const local = createMemoryFuseFileSystem();
  await writeFuseFile(local, "/target", prior);
  const fs = createMountFuseFileSystem([{path:'/',core:local,readOnly:false},{path:"/dav",core:remote,readOnly:false}]);
  const shell = new Shell({ fs: fs }).use(standardCommands()).use(zstdCommands());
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
