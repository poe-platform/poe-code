import assert from "node:assert/strict";
import test from "node:test";
import { compareFuseInodes, registerFuseIdentity, resolveFuseIdentity, resolveFusePath, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createWebDavFuseFileSystem } from "../../../src/fs/webdav/index.js";
import { compareEntries } from "../public-comparison.js";
import { MockDav } from "./mock.js";

const baseUrl = "https://constructor.example/dav/";
const payload = Uint8Array.of(0, 255, 128, 65);
const previous = Uint8Array.of(79, 76, 68);

function provider() {
  const mock = new MockDav();
  mock.files.set("/source", payload.slice());
  mock.files.set("/target", previous.slice());
  const remote = createWebDavFuseFileSystem({ baseUrl, fetch: mock.createFetch() });
  return { mock, remote };
}

function unchanged(mock: MockDav) {
  assert.deepEqual(mock.files.get("/source"), payload);
  assert.deepEqual(mock.files.get("/target"), previous);
  assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
}

test("DAV views query each retained resource once and preserve aliases across transports", async () => {
  const { mock, remote } = provider();
  const second = createWebDavFuseFileSystem({ baseUrl, fetch: mock.createFetch() });
  const controller = new AbortController();
  const calls: string[] = [];
  function observed(core: FuseFileSystem, label: string) {
    const view = { ...core };
    registerFuseIdentity(view, async (ino, options) => {
      calls.push(label);
      assert.equal(options.signal, controller.signal);
      assert.equal((await core.getattr(ino, undefined, options)).type, "file");
      return resolveFuseIdentity(core, ino, options);
    });
    return view;
  }
  try {
    const left = observed(remote, "first"), right = observed(second, "second");
    const source = await resolveFusePath(left, "/./source");
    try {
      for (const [path, expected] of [["/source", true], ["/target", false]] as const) {
        calls.length = 0;
        const target = await resolveFusePath(right, path);
        try {
          assert.equal(await compareFuseInodes(left, source.ino, right, target.ino, { signal: controller.signal }), expected);
          assert.deepEqual(calls, ["first", "second"]);
        } finally { await target.forget(); }
      }
    } finally { await source.forget(); }
    unchanged(mock);
  } finally { await remote.destroy(); await second.destroy(); }
});

test("DAV without cross-store authority stays unknown and isolated mock stores prove distinctness", async () => {
  const { mock, remote } = provider();
  const first = mock.createIsolatedFileSystem({ baseUrl }), alias = mock.createIsolatedFileSystem({ baseUrl });
  const other = new MockDav(); other.files.set("/source", payload.slice());
  const independent = other.createIsolatedFileSystem({ baseUrl });
  const memory = createMemoryFuseFileSystem();
  try {
    assert.equal(await compareEntries(remote, "/source", memory, "/"), "unknown");
    assert.equal(await compareEntries(first, "/source", memory, "/"), "distinct");
    assert.equal(await compareEntries(first, "/source", alias, "/source"), "same");
    assert.equal(await compareEntries(first, "/source", alias, "/target"), "distinct");
    assert.equal(await compareEntries(first, "/source", independent, "/source"), "distinct");
    unchanged(mock);
    assert.deepEqual(other.files.get("/source"), payload);
  } finally {
    await first.destroy(); await alias.destroy(); await independent.destroy();
    await remote.destroy(); await memory.destroy();
  }
});

for (const outcome of ["denied", "abort", "unknown"] as const) test(`DAV retained identity exposes ${outcome} without consulting another authority after failure`, async () => {
  const { mock, remote } = provider();
  const first = { ...remote }, second = { ...remote };
  const controller = new AbortController(), reason = new FsError("EACCES");
  const calls: string[] = [];
  registerFuseIdentity(first, async (ino, options) => {
    calls.push("first");
    await remote.getattr(ino, undefined, options);
    if (outcome === "denied") throw reason;
    if (outcome === "abort") controller.abort(reason);
    return undefined;
  });
  registerFuseIdentity(second, (ino, options) => {
    calls.push("second");
    return resolveFuseIdentity(remote, ino, options);
  });
  try {
    const result = compareEntries(first, "/source", second, "/source", { signal: controller.signal });
    if (outcome === "unknown") {
      assert.equal(await result, "unknown");
      assert.deepEqual(calls, ["first", "second"]);
    } else {
      await assert.rejects(result, error => error === reason);
      assert.deepEqual(calls, ["first"]);
    }
    unchanged(mock);
  } finally { await remote.destroy(); }
});

test("DAV metadata failure and pre-abort precede the native authority", async () => {
  const { mock, remote } = provider();
  const denied = createWebDavFuseFileSystem({ baseUrl, fetch: async () => new Response(null, { status: 403 }) });
  let calls = 0;
  for (const fs of [remote, denied]) registerFuseIdentity(fs, () => { calls++; return undefined; });
  try {
    await assert.rejects(compareEntries(remote, "/missing", remote, "/target"), { code: "ENOENT" });
    await assert.rejects(compareEntries(denied, "/source", remote, "/target"), { code: "EACCES" });
    const reason = new FsError("ENOENT");
    await assert.rejects(compareEntries(remote, "/source", remote, "/target", { signal: AbortSignal.abort(reason) }), error => error === reason);
    assert.equal(calls, 0);
    unchanged(mock);
  } finally { await denied.destroy(); await remote.destroy(); }
});

test("only the current native DAV authority runs, and invalid same-inode results fail EIO", async () => {
  const { mock, remote } = provider(), view = { ...remote };
  let previousCalls = 0, currentCalls = 0;
  registerFuseIdentity(view, () => { previousCalls++; return undefined; });
  registerFuseIdentity(view, (ino, control) => { currentCalls++; return resolveFuseIdentity(remote, ino, control); });
  const entry = await resolveFusePath(view, "/source");
  try {
    assert.equal(await compareEntries(view, "/source", remote, "/source"), "same");
    assert.equal(previousCalls, 0); assert.equal(currentCalls, 1);
    Object.defineProperty(view, "sameInode", { value: async () => "invalid" });
    await assert.rejects(compareFuseInodes(view, entry.ino, view, entry.ino, {}), { code: "EIO" });
    unchanged(mock);
  } finally { await entry.forget(); await remote.destroy(); }
});
