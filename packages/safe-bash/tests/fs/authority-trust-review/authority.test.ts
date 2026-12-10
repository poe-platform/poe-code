import { linkFusePath, readFuseDirectory, readFuseFile, registerFuseIdentity, resolveFuseIdentity, resolveFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { mkdtemp,rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { runCopy } from "../mount/identity-authority-review/implementation/support.js";
import { FsError } from "../../../src/contracts/errors.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { openRealFuseFileSystem } from "../../../src/fs/real/index.js";
import type { S3HeadOutput,S3Transport } from "../../../src/fs/s3/index.js";
import { createS3Transport,MockS3Client,createS3FuseFileSystem,S3ServiceError } from "../../../src/fs/s3/index.js";
import { compareEntries } from "../public-comparison.js";

import { createWebDavFuseFileSystem } from "../../../src/fs/webdav/index.js";

import { MockDav,multistatus,resource,xmlResponse } from "../webdav/mock.js";

const sourceBytes = new Uint8Array([0, 255, 19, 65, 10, 128]);
const targetBytes = new Uint8Array([79, 76, 68, 0]);
const keepBytes = new Uint8Array([75, 69, 69, 80]);
const options = { timeout: 5000 };

function opaque<Backend extends object>(backend: Backend, overrides: Partial<Backend> = {}): Backend {
  return new Proxy(backend, { get(target, property) {
    if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property);
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

function mounted(left: FuseFileSystem, right: FuseFileSystem) {
  return createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:left,readOnly:false},{path:"/right",core:right,readOnly:false}]);
}

async function seed(filesystem: FuseFileSystem) {
  await writeFuseFile(filesystem, "/source", sourceBytes);
  await writeFuseFile(filesystem, "/target", targetBytes);
  await writeFuseFile(filesystem, "/keep", keepBytes);
}

async function contents(filesystem: FuseFileSystem) {
  return Object.fromEntries(await Promise.all((await readFuseDirectory(filesystem, "/")).map(async entry => {
    const name = new TextDecoder().decode(entry.name);
    return [name, entry.type === "file" ? [...await readFuseFile(filesystem, `/${name}`, { maxBytes: 1024 })] : entry.type];
  })));
}

const original = () => ({ source: [...sourceBytes], target: [...targetBytes], keep: [...keepBytes] });
const copied = () => ({ ...original(), target: [...sourceBytes] });
const observe = (name: string, value: unknown) => console.log(JSON.stringify({ review: name, value }));

async function copy(fs: FuseFileSystem, source: string, target: string, error?: RegExp) {
  const result = await runCopy(fs, source, target);
  assert.equal(result.exitCode, error ? 1 : 0, result.stderr);
  if (error) assert.match(result.stderr, error);
  else assert.equal(result.stderr, "");
}

function s3(store = new MockS3Client({ buckets: ["bucket"] }), transport: S3Transport = opaque(store, {
  headObject: async (input, settings) => ({ ...await store.headObject(input, settings) }),
})) {
  return { store, fs: createS3FuseFileSystem({ bucket: "bucket", transport }) };
}

function dav(store = new MockDav()) {
  return { store, fs: createWebDavFuseFileSystem({ baseUrl: "https://same.invalid/dav/", fetch: (url, init) => store.fetch(url, init), requestStreamSupport: true, timeoutMs: 1000 }) };
}

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Value>((accept, refuse) => { resolve = accept; reject = refuse; });
  return { promise, resolve, reject };
}

test("01 opaque S3 views refuse native copy without cross-view identity before body or publication", options, async () => {
  const { store, fs } = s3();
  await seed(fs);
  const other = s3(store).fs;
  const mount = mounted(createReadOnlyFuseFileSystem(fs), other);
  const offset = store.requests.length;
  await copy(mount, "/left/source", "/right/target", /ENOTSUP/u);
  assert.ok(store.requests.length > offset);
  assert.ok(store.requests.slice(offset).every(request => request.operation === "headObject" || request.operation === "listObjectsV2"));
  assert.deepEqual(await contents(fs), original());
  const shared = mounted(createReadOnlyFuseFileSystem(fs), fs);
  await copy(shared, "/left/source", "/right/target");
  await copy(shared, "/left/source", "/right/source", /same file/u);
  assert.deepEqual(await contents(fs), copied());
});

test("02 independent DAV clients use live resource IDs for distinct files and aliases", options, async () => {
  const { store, fs } = dav();
  await seed(fs);
  const other = dav(store).fs, mount = mounted(fs, other);
  const offset = store.requests.length;
  assert.equal(await compareEntries(fs, "/source", other, "/target"), "distinct");
  await copy(mount, "/left/source", "/right/source", /same file/u);
  assert.ok(store.requests.slice(offset).every(request => request.init.method === "PROPFIND"));
  assert.deepEqual(await contents(fs), original());
  await copy(mount, "/left/source", "/right/target");
  assert.deepEqual(await contents(fs), copied());
});

test("03 distinct Real instances share actual backing, permit distinct copy and reject hardlink alias", options, async () => {
  const directory = await mkdtemp(fileURLToPath(new URL("./.real-views-", import.meta.url)));
  try {
    const left = await openRealFuseFileSystem(directory);
    const right = await openRealFuseFileSystem(directory);
    await seed(left);
    await linkFusePath(left, "/source", "/alias");
    const mount = mounted(left, right);
    await copy(mount, "/left/source", "/right/target");
    await copy(mount, "/left/source", "/right/alias", /same file/u);
    const expected = { ...copied(), alias: [...sourceBytes] };
    observe("03", await contents(left));
    assert.deepEqual(await contents(left), expected);
    assert.deepEqual(await contents(right), expected);
    await Promise.all([left.destroy(), right.destroy()]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("04 actual distinct maps override identical URL bucket key and client hints", options, async () => {
  for (const make of [s3, dav]) {
    const left = make().fs;
    const right = make().fs;
    await seed(left);
    await seed(right);
    const relation = await compareEntries(left, "/source", right, "/source");
    assert.equal(relation, make === dav ? "distinct" : "unknown");
    const mount = mounted(left, right);
    if (make === dav) {
      await copy(mount, "/left/source", "/right/target");
      assert.deepEqual(await contents(right), copied());
    } else {
      await copy(mount, "/left/source", "/right/target", /ENOTSUP/u);
      assert.deepEqual(await contents(right), original());
      await copy(mount, "/left/source", "/right/new");
      assert.deepEqual(await readFuseFile(right, "/new"), sourceBytes);
    }
    assert.deepEqual(await contents(left), original());
    observe("04", { backend: left.constructor.name, left: await contents(left), right: await contents(right) });
  }
});

test("05 legitimate Real DAV overlap refuses unknown, then truthful existing comparison permits distinct copy", options, async () => {
  const directory = await mkdtemp(fileURLToPath(new URL("./.real-dav-", import.meta.url)));
  try {
    const real = await openRealFuseFileSystem(directory);
    await seed(real);
    const requests: string[] = [];
    const identities = new Map<string, Awaited<ReturnType<typeof resolveFuseIdentity>>>();
    const remote = createWebDavFuseFileSystem({ baseUrl: "http://127.0.0.1/dav/", timeoutMs: 1000, fetch: async (url, init) => {
      const path = decodeURIComponent(new URL(url).pathname.slice(4)).replace(/\/$/, "") || "/";
      const method = init.method ?? "GET";
      const settings = init.signal ? { signal: init.signal } : {};
      requests.push(`${method} ${path}`);
      try {
        if (method === "GET") return new Response(new Uint8Array(await readFuseFile(real, path, settings)));
        if (method !== "PROPFIND") return new Response(null, { status: 405 });
        const entry = await resolveFusePath(real, path, settings);
        try {
          const identity = await resolveFuseIdentity(real, entry.ino, settings);
          assert.ok(identity && typeof identity.node === "string");
          const id = `urn:fs:${identity.node}`;
          identities.set(id, identity);
          const extra = `<z:propstat><z:prop><z:resource-id><z:href>${id}</z:href></z:resource-id></z:prop><z:status>HTTP/1.1 200 OK</z:status></z:propstat>`;
          return xmlResponse(multistatus(resource(`/dav${path}`, entry.attr.type === "directory", Number(entry.attr.size), extra)));
        } finally { await entry.forget(); }
      } catch (error) {
        if (error instanceof FsError && error.code === "ENOENT") return new Response(null, { status: 404 });
        throw error;
      }
    } });
    assert.equal(await compareEntries(real, "/source", remote, "/source"), "unknown");
    await copy(mounted(real, remote), "/left/source", "/right/source", /ENOTSUP/u);
    await copy(mounted(remote, real), "/left/source", "/right/source", /ENOTSUP/u);
    assert.ok(requests.every(request => request.startsWith("PROPFIND ")));
    assert.deepEqual(await contents(real), original());
    const known = { ...remote };
    registerFuseIdentity(known, async (ino, settings) => {
      const id = await resolveFuseIdentity(remote, ino, settings);
      return typeof id?.node === "string" ? identities.get(id.node) : undefined;
    });
    assert.equal(await compareEntries(known, "/source", real, "/source"), "same");
    await copy(mounted(known, real), "/left/source", "/right/source", /same file/u);
    await copy(mounted(known, real), "/left/source", "/right/target");
    assert.deepEqual(await contents(real), copied());
    await Promise.all([remote.destroy(), real.destroy()]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("08 late metadata denial and buffered body failure propagate EACCES without target effects", options, async () => {
  for (const stage of ["metadata", "body"] as const) {
    const store = new MockS3Client({ buckets: ["bucket"] });
    let armed = false;
    const transport = createS3Transport(store, { ...store.capabilities, streamingRead: false });
    const head = transport.headObject;
    const get = transport.getObject;
    transport.headObject = async (input, settings) => {
      if (armed && stage === "metadata" && input.Key === "source") throw new S3ServiceError("AccessDenied", 403);
      return { ...await head(input, settings) };
    };
    transport.getObject = async (input, settings) => {
      if (armed && stage === "body") throw new S3ServiceError("AccessDenied", 403);
      return get(input, settings);
    };
    const fs = s3(store, transport).fs;
    const target = createMemoryFuseFileSystem();
    await seed(fs);
    await seed(target);
    assert.equal(await compareEntries(fs, "/source", target, "/target"), "unknown");
    armed = true;
    await copy(mounted(fs, target), "/left/source", "/right/new", /EACCES/u);
    armed = false;
    assert.deepEqual(await contents(fs), original());
    assert.deepEqual(await contents(target), original());
    observe("08", { stage, source: await contents(fs), target: await contents(target) });
  }
});

test("09 pending metadata cancellation preserves files and handles late rejection", options, async () => {
  const store = new MockS3Client({ buckets: ["bucket"] });
  const entered = deferred<void>();
  const pending = deferred<S3HeadOutput>();
  let armed = false;
  let suppliedSignal: AbortSignal | undefined;
  const transport = opaque(store, { headObject: async (input, settings) => {
    if (armed && input.Key === "source") { suppliedSignal = settings?.abortSignal; entered.resolve(); return pending.promise; }
    return store.headObject(input, settings);
  } });
  const fs = s3(store, transport).fs;
  const target = createMemoryFuseFileSystem();
  await seed(fs);
  await seed(target);
  armed = true;
  const controller = new AbortController();
  const reason = new FsError("ENOENT", { message: "caller cancellation, not missing source" });
  const operation = runCopy(mounted(fs, target), "/left/source", "/right/new", controller.signal);
  const rejection = assert.rejects(operation, error => error === reason);
  await entered.promise;
  controller.abort(reason);
  await rejection;
  assert.ok(suppliedSignal?.aborted);
  pending.reject(new Error("late HEAD rejection"));
  await nextTurn();
  armed = false;
  assert.deepEqual(await contents(fs), original());
  assert.deepEqual(await contents(target), original());
  observe("09", { error: "ECANCELED", callerReasonCode: reason.code, source: await contents(fs), target: await contents(target) });
});

test("10 initial streamed body cancellation leaves the created empty destination", options, async () => {
  const store = new MockS3Client({ buckets: ["bucket"] });
  const entered = deferred<void>();
  const pending = deferred<IteratorResult<Uint8Array>>();
  let armed = false;
  let returned = 0;
  let suppliedSignal: AbortSignal | undefined;
  const transport = opaque(store, { getObjectStream: async (input, settings) => {
    if (!armed) return store.getObjectStream(input, settings);
    suppliedSignal = settings?.abortSignal;
    const originalResponse = await store.getObjectStream(input, settings);
    return { ...originalResponse, Body: { [Symbol.asyncIterator]() { return {
      next() { entered.resolve(); return pending.promise; },
      async return() { returned++; return { done: true as const, value: undefined }; },
    }; } } };
  } });
  const fs = s3(store, transport).fs;
  const target = createMemoryFuseFileSystem();
  await seed(fs);
  await seed(target);
  armed = true;
  const controller = new AbortController();
  const reason = new Error("body cancelled");
  const operation = runCopy(mounted(fs, target), "/left/source", "/right/new", controller.signal);
  const rejection = assert.rejects(operation, error => error === reason);
  await entered.promise;
  controller.abort(reason);
  await rejection;
  pending.reject(new Error("late body rejection"));
  await nextTurn();
  assert.ok(suppliedSignal?.aborted);
  assert.equal(returned, 1);
  armed = false;
  assert.deepEqual(await contents(fs), original());
  assert.deepEqual(await contents(target), { ...original(), new: [] });
  observe("10 initial read cancellation after destination creation", { error: reason.message, returned, source: await contents(fs), target: await contents(target) });
});

test("11 an unregistered view cannot override a retained hardlink identity", options, async () => {
  const memory = createMemoryFuseFileSystem();
  await seed(memory);
  await linkFusePath(memory, "/source", "/alias");
  const view = createReadOnlyFuseFileSystem(memory);
  const registered = { ...view };
  registerFuseIdentity(registered, (ino, settings) => resolveFuseIdentity(view, ino, settings));
  const unregistered = { ...view };
  assert.equal(await compareEntries(registered, "/alias", memory, "/source"), "same");
  assert.equal(await compareEntries(unregistered, "/alias", memory, "/source"), "unknown");
  await copy(mounted(registered, memory), "/left/alias", "/right/source", /same file/u);
  await copy(mounted(unregistered, memory), "/left/alias", "/right/source", /ENOTSUP/u);
  assert.deepEqual(await contents(memory), { ...original(), alias: [...sourceBytes] });
});

test("12 readonly S3 and DAV destinations reject overwrite before body acquisition", options, async () => {
  for (const make of [s3, dav]) {
    const target = make().fs;
    const source = target;
    await seed(target);
    let reads = 0;
    const reader = { ...source, read: async () => { reads++; throw new Error("unexpected read"); } };
    registerFuseIdentity(reader, (ino, settings) => resolveFuseIdentity(source, ino, settings));
    await copy(mounted(reader, createReadOnlyFuseFileSystem(target)), "/left/source", "/right/target", /EROFS/u);
    assert.equal(reads, 0);
    assert.deepEqual(await contents(source), original());
    assert.deepEqual(await contents(target), original());
    observe("12", { backend: target.constructor.name, reads, source: await contents(source), target: await contents(target) });
  }
});
