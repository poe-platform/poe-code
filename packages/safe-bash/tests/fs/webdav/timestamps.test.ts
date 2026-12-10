import { readFuseFile, removeFusePath, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { agentCommands, Shell, createWebDavFuseFileSystem } from "../../../src/index.js";
import { MockDav, multistatus, xmlResponse } from "./mock.js";
import { namespace, PropertyDav, withLoopbackDav } from "./property-fixture.js";

function fixture(mock = new PropertyDav()) {
  mock.base.files.set("/file", new Uint8Array([0, 255, 128]));
  const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch });
  return { fs, mock };
}

test("utimes persists millisecond timestamps across adapter instances without changing bytes", async () => {
  const { fs, mock } = fixture();
  await setattrFusePath(fs, "/file", { atimeNs: 1_234_500_000n, mtimeNs: -6_789_000_000n });
  const next = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch });
  assert.equal((await statFusePath(next, "/file")).atimeNs, 1_234_500_000n);
  assert.equal((await statFusePath(next, "/file")).mtimeNs, -6_789_000_000n);
  assert.deepEqual(await readFuseFile(next, "/file"), new Uint8Array([0, 255, 128]));
  const patch = mock.base.requests.find(request => request.init.method === "PROPPATCH")!;
  assert.equal(patch.headers.get("If-Match"), mock.base.etag("/file"));
  assert.ok(!String(patch.init.body).includes("getlastmodified"));
  await setattrFusePath(fs, "/", { atimeNs: 1_000_000n, mtimeNs: 2_000_000n });
  assert.equal((await statFusePath(fs, "/")).mtimeNs, 2_000_000n);
  await writeFuseFile(fs, "/file", new Uint8Array([9]));
  assert.equal((await statFusePath(next, "/file")).atimeNs, 0n, "timestamps bound to a different representation are ignored");
});

test("timestamp validation and missing targets cause no creation or mutation", async () => {
  const { fs, mock } = fixture();
  const entry = await fs.lookup(fs.root, new TextEncoder().encode("file"));
  try {
    assert.ok(fs.setattr);
    const requestCount = mock.base.requests.length;
    for (const field of ["atimeNs", "mtimeNs"] as const) {
      for (const value of [NaN, Infinity, -Infinity]) {
        await assert.rejects(Reflect.apply(fs.setattr, fs, [entry.ino, { [field]: value }]), { code: "EINVAL" });
      }
      const beyondDateRange = 8_640_000_000_000_001n * 1_000_000n;
      await assert.rejects(fs.setattr(entry.ino, { [field]: beyondDateRange }), { code: "ENOTSUP" });
    }
    assert.equal(mock.base.requests.length, requestCount);
  } finally { await fs.forget(entry.ino, 1); }
  const reason = new Error("cancelled");
  await assert.rejects(setattrFusePath(fs, "/file", { atimeNs: 0n, mtimeNs: 0n }, { signal: AbortSignal.abort(reason) }), error => error === reason);
  await assert.rejects(setattrFusePath(fs, "/missing", { atimeNs: 0n, mtimeNs: 0n }), { code: "ENOENT" });
  assert.ok(!mock.base.files.has("/missing"));
  assert.ok(!mock.base.requests.some(request => request.init.method === "PROPPATCH"));
});

test("unsupported, denied, locked and stale timestamp updates preserve remote state", async () => {
  for (const [status, code] of [[403, "EACCES"], [423, "EBUSY"], [424, "EIO"], [507, "ENOSPC"]] as const) {
    const { fs, mock } = fixture();
    mock.propertyStatus = status;
    await assert.rejects(setattrFusePath(fs, "/file", { atimeNs: 1_000_000n, mtimeNs: 2_000_000n }), { code });
    assert.equal(mock.properties.size, 0);
    assert.deepEqual(mock.base.files.get("/file"), new Uint8Array([0, 255, 128]));
  }
  const unsupported = new MockDav();
  unsupported.files.set("/file", new Uint8Array([7]));
  await assert.rejects(setattrFusePath(createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: unsupported.fetch }), "/file", { atimeNs: 0n, mtimeNs: 0n }), { code: "ENOTSUP" });
  const { mock } = fixture();
  const racing = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => {
    if (init.method === "PROPPATCH") mock.base.files.set("/file", new Uint8Array([42]));
    return mock.fetch(url, init);
  } });
  await assert.rejects(setattrFusePath(racing, "/file", { atimeNs: 1_000_000n, mtimeNs: 2_000_000n }), { code: "EAGAIN" });
  assert.equal(mock.properties.size, 0);
  mock.base.locks.set("/file", { token: "urn:uuid:another-writer", expires: Date.now() + 60_000 });
  await assert.rejects(setattrFusePath(fixture(mock).fs, "/file", { atimeNs: 1_000_000n, mtimeNs: 2_000_000n }), { code: "EBUSY" });
  assert.equal(mock.properties.size, 0);
});

test("PROPPATCH requires exactly the requested resource and successful property result", async () => {
  for (const [body, code] of [
    [multistatus(), "EIO"],
    [multistatus('<z:response><z:href>/dav/file</z:href><z:status>HTTP/1.1 200 OK</z:status></z:response>'), "EIO"],
    [multistatus('<z:response><z:href>/dav/other</z:href></z:response>'), "EACCES"],
    [multistatus('<z:response><z:href>/dav/file</z:href><z:propstat><z:prop><z:timestamps/></z:prop><z:status>HTTP/1.1 200 OK</z:status></z:propstat></z:response>'), "EIO"],
    [multistatus(`<z:response><z:href>/dav/file</z:href><z:propstat><z:prop><v:timestamps xmlns:v="${namespace}"/></z:prop><z:status>HTTP/1.1 201 Created</z:status></z:propstat></z:response>`), "EIO"],
  ] as const) {
    const { mock } = fixture();
    const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: (url, init) =>
      init.method === "PROPPATCH" ? Promise.resolve(xmlResponse(body)) : mock.fetch(url, init) });
    await assert.rejects(setattrFusePath(fs, "/file", { atimeNs: 1_000_000n, mtimeNs: 2_000_000n }), { code });
  }
});

test("invalid persisted timestamps fail closed while stale representation metadata is ignored", async () => {
  const { fs, mock } = fixture();
  for (const value of ["null", "{}", "invalid-json", JSON.stringify({ version: 1, type: "file", etag: 'W/"weak"', atimeMs: 1, mtimeMs: 2 }),
    JSON.stringify({ version: 1, type: "file", etag: mock.base.etag("/file"), atimeMs: "1", mtimeMs: 2 }),
    JSON.stringify({ version: 1, type: "file", etag: mock.base.etag("/file"), atimeMs: 1, mtimeMs: 1e20 })]) {
    mock.properties.set("/file", value);
    await assert.rejects(statFusePath(fs, "/file"), { code: "EIO" });
  }
  mock.properties.set("/file", JSON.stringify({ version: 1, type: "file", etag: '"old-version"', atimeMs: 1, mtimeMs: 2 }));
  assert.equal((await statFusePath(fs, "/file")).atimeNs, 0n);
});

test("loopback touch and native retained gzip preserve bytes and timestamps", async () => {
  const mock = new PropertyDav();
  const payload = new Uint8Array([0, 255, 128, 10]);
  await withLoopbackDav(mock.fetch, async baseUrl => {
    const fs = createWebDavFuseFileSystem({ baseUrl, fetch, timeoutMs: 2000 });
    const shell = new Shell({ fs: fs }).use(agentCommands());
    try {
      await writeFuseFile(fs, "/file", (async function* () { yield payload.subarray(0, 2); yield payload.subarray(2); })());
      const created = await shell.exec("touch /new && touch /new");
      assert.equal(created.exitCode, 0, created.stderr);
      const createdTime = (await statFusePath(fs, "/new")).mtimeNs;
      assert.ok(createdTime !== undefined && createdTime > 0n);
      await setattrFusePath(fs, "/file", { atimeNs: 12_345_000_000n, mtimeNs: 67_890_000_000n });
      const beforeNamedInput = new Map([...mock.base.files].map(([path, data]) => [path, data?.slice() ?? null]));
      const beforeProperties = new Map(mock.properties);
      const namedRequestCount = mock.base.requests.length;
      const namedInput = await shell.exec("gzip -c /file");
      assert.equal(namedInput.exitCode, 0, namedInput.stderr);
      assert.deepEqual(new Uint8Array(gunzipSync(namedInput.stdoutBytes)), payload);
      assert.equal(namedInput.stderr, "");
      assert.ok(mock.base.requests.slice(namedRequestCount).some(request => request.init.method === "GET"));
      assert.deepEqual(mock.base.files, beforeNamedInput);
      assert.deepEqual(mock.properties, beforeProperties);
      const result = await shell.exec("set -o pipefail; gzip -c < /file > /file.gz && gzip -dc < /file.gz | sha256sum");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, createHash("sha256").update(payload).digest("hex") + "  -\n");
      assert.deepEqual(new Uint8Array(gunzipSync(await readFuseFile(fs, "/file.gz"))), payload);
      assert.deepEqual(await readFuseFile(fs, "/file"), payload);
      const copied = await shell.exec("touch -r /file /new");
      assert.equal(copied.exitCode, 0, copied.stderr);
      assert.equal((await statFusePath(fs, "/new")).atimeNs, 12_345_000_000n);
      assert.equal((await statFusePath(fs, "/new")).mtimeNs, 67_890_000_000n);
      await removeFusePath(fs, "/file.gz");
      const beforeNamedOutput = new Map([...mock.base.files].map(([path, data]) => [path, data?.slice() ?? null]));
      for (const command of ["gzip -c /file", "gzip -t /file", "gzip -k /file"]) {
        const requestCount = mock.base.requests.length;
        const named = await shell.exec(command);
        const commandRequests = mock.base.requests.slice(requestCount);
        assert.ok(commandRequests.some(request => request.init.method === "GET"));
        if (command.includes("-t")) {
          assert.equal(named.exitCode, 1);
          assert.equal(named.stdout, "");
          assert.match(named.stderr, /not in gzip format/u);
        } else {
          assert.equal(named.exitCode, 0, named.stderr);
          assert.equal(named.stderr, "");
          if (command.includes("-c")) assert.deepEqual(new Uint8Array(gunzipSync(named.stdoutBytes)), payload);
          else {
            assert.equal(named.stdout, "");
            assert.deepEqual(new Uint8Array(gunzipSync(await readFuseFile(fs, "/file.gz"))), payload);
          }
        }
        if (!command.includes("-k")) assert.deepEqual(mock.base.files, beforeNamedOutput);
        assert.deepEqual(await readFuseFile(fs, "/file"), payload);
      }
    } finally {
      await shell.dispose();
    }
    assert.equal(mock.base.locks.size, 0);
  });
});
