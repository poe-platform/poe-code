import assert from "node:assert/strict";
import test from "node:test";
import { createNodeFsBridge } from "@poe-code/safe-fs/node";
import { readFuseFile, type FuseMutationOptions } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../../../src/contracts/errors.js";
import { createWebDavFuseFileSystem } from "../../../../src/fs/webdav/index.js";
import { MockDav } from "../mock.js";

const baseUrl = "https://authority.example/dav/";
const bytes = (value: string) => new TextEncoder().encode(value);
function fixture() {
  const mock = new MockDav();
  mock.files.set("/source", bytes("SOURCE"));
  mock.files.set("/target", bytes("OLD"));
  const filesystem = createWebDavFuseFileSystem({ baseUrl, fetch: mock.fetch, requestStreamSupport: true });
  return { filesystem, mock };
}

for (const operation of ["publish", "rename"] as const) {
  for (const kind of ["source revision", "source absence", "retained ancestor"] as const) {
    test(`direct ${operation} rejects unsupported ${kind} authority before effects`, async () => {
      const { filesystem, mock } = fixture();
      const source = await filesystem.lookup(filesystem.root, bytes("source"));
      const target = await filesystem.lookup(filesystem.root, bytes("target"));
      const before = mock.requests.length;
      const guard: FuseMutationOptions = kind === "retained ancestor"
        ? { ancestors: [{ parent: filesystem.root, name: bytes("source"), ino: source.ino }] }
        : { entries: [{ parent: filesystem.root, name: bytes("source"), expected: kind === "source absence" ? null : source.attr.revision! }] };
      let consumed = false;
      try {
        const pending = operation === "rename"
          ? filesystem.rename!(filesystem.root, bytes("source"), filesystem.root, bytes("target"), guard)
          : filesystem.publish!(filesystem.root, bytes("target"), (async function* () { consumed = true; yield bytes("SOURCE"); })(),
            { ...guard, expected: target.attr.revision! });
        await assert.rejects(pending, { code: "ENOTSUP" });
        assert.equal(consumed, false);
        assert.equal(mock.requests.length, before);
        assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
        assert.deepEqual(mock.files.get("/source"), bytes("SOURCE"));
        assert.deepEqual(mock.files.get("/target"), bytes("OLD"));
      } finally {
        await filesystem.forget(source.ino, 1); await filesystem.forget(target.ino, 1); await filesystem.destroy();
      }
    });
  }
}

test("direct conditional publication honors the retained target revision", async () => {
  const { filesystem, mock } = fixture();
  const target = await filesystem.lookup(filesystem.root, bytes("target"));
  const etag = mock.etag("/target");
  try {
    const published = await filesystem.publish!(filesystem.root, bytes("target"), (async function* () { yield bytes("SOURCE"); })(), { expected: target.attr.revision! });
    await filesystem.forget(published.ino, 1);
    assert.deepEqual(mock.files.get("/target"), bytes("SOURCE"));
    assert.deepEqual(mock.files.get("/source"), bytes("SOURCE"));
    assert.equal(mock.requests.find(request => request.init.method === "PUT")!.headers.get("If-Match"), etag);
  } finally { await filesystem.forget(target.ino, 1); await filesystem.destroy(); }
});

test("a stale retained target cannot overwrite a concurrent representation", async () => {
  const { filesystem, mock } = fixture();
  const target = await filesystem.lookup(filesystem.root, bytes("target"));
  mock.files.set("/target", bytes("WINNER"));
  try {
    await assert.rejects(filesystem.publish!(filesystem.root, bytes("target"), (async function* () { yield bytes("SOURCE"); })(), { expected: target.attr.revision! }), { code: "EAGAIN" });
    assert.deepEqual(mock.files.get("/target"), bytes("WINNER"));
    assert.deepEqual(mock.files.get("/source"), bytes("SOURCE"));
  } finally { await filesystem.forget(target.ino, 1); await filesystem.destroy(); }
});

test("a revision from another provider cannot authorize publication", async () => {
  const { filesystem, mock } = fixture(), other = fixture();
  const target = await other.filesystem.lookup(other.filesystem.root, bytes("target"));
  try {
    await assert.rejects(filesystem.publish!(filesystem.root, bytes("target"), (async function* () { yield bytes("SOURCE"); })(), { expected: target.attr.revision! }), { code: "EAGAIN" });
    assert.equal(mock.requests.length, 0);
    assert.deepEqual(mock.files.get("/target"), bytes("OLD"));
  } finally { await other.filesystem.forget(target.ino, 1); await other.filesystem.destroy(); await filesystem.destroy(); }
});

for (const existing of [false, true]) test(`native copy preserves bytes with an existing target=${existing}`, async () => {
  const { filesystem, mock } = fixture();
  if (!existing) mock.files.delete("/target");
  const sourceTag = mock.etag("/source"), targetTag = mock.etag("/target");
  try {
    await createNodeFsBridge(filesystem).copyFile("/source", "/target");
    assert.deepEqual(await readFuseFile(filesystem, "/source"), bytes("SOURCE"));
    assert.deepEqual(await readFuseFile(filesystem, "/target"), bytes("SOURCE"));
    const puts = mock.requests.filter(request => request.init.method === "PUT");
    assert.ok(puts.every(request => request.headers.has("If-Match") || request.headers.get("If-None-Match") === "*"));
    const put = puts[0]!;
    assert.equal(put.headers.get(existing ? "If-Match" : "If-None-Match"), existing ? targetTag : "*");
    assert.equal(mock.requests.find(request => request.init.method === "GET")!.headers.get("If-Match"), sourceTag);
    assert.ok(mock.requests.every(request => !["COPY", "LOCK", "UNLOCK"].includes(request.init.method!)));
  } finally { await filesystem.destroy(); }
});

test("self-rename keeps the source and cancellation retains its exact reason before effects", async () => {
  const { filesystem, mock } = fixture();
  try {
    await filesystem.rename!(filesystem.root, bytes("source"), filesystem.root, bytes("source"));
    assert.deepEqual(mock.files.get("/source"), bytes("SOURCE"));
    assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
    const before = mock.requests.length, reason = new FsError("ENOENT");
    await assert.rejects(filesystem.rename!(filesystem.root, bytes("source"), filesystem.root, bytes("source"),
      { signal: AbortSignal.abort(reason) }), error => error === reason);
    assert.equal(mock.requests.length, before);
  } finally { await filesystem.destroy(); }
});

test("native copy cannot overwrite a writer after a PUT acknowledgement without a validator", async () => {
  const mock = new MockDav();
  mock.files.set("/source", bytes("SOURCE"));
  mock.files.set("/target", bytes("OLD"));
  const winner = bytes("WINNER");
  let acknowledged = false;
  const filesystem = createWebDavFuseFileSystem({ baseUrl, fetch: async (url, init) => {
    const response = await mock.fetch(url, init);
    if (init.method === "PUT" && response.status === 204 && !acknowledged) {
      assert.equal(response.headers.get("ETag"), null);
      acknowledged = true;
      mock.files.set("/target", winner);
    }
    return response;
  } });
  try {
    try { await createNodeFsBridge(filesystem).copyFile("/source", "/target"); }
    catch (error) { assert.ok(error instanceof FsError && ["EAGAIN", "ENOTSUP"].includes(error.code)); }
    assert.equal(acknowledged, true);
    assert.deepEqual(mock.files.get("/target"), winner);
    assert.deepEqual(mock.files.get("/source"), bytes("SOURCE"));
  } finally { await filesystem.destroy(); }
});
