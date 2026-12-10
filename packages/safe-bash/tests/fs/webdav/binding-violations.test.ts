import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createWebDavFuseFileSystem } from "../../../src/fs/webdav/index.js";
import { compareEntries } from "../public-comparison.js";
import { runCopy } from "../mount/identity-authority-review/implementation/support.js";
import { MockDav } from "./mock.js";

const baseUrl = "https://binding.invalid/dav/";
for (const direction of ["to-remote", "from-remote"] as const) {
  test(`WebDAV metadata cannot authorize a cross-storage overwrite ${direction}`, async () => {
    const local = createMemoryFuseFileSystem();
    const mock = new MockDav();
    const localBytes = Uint8Array.of(0, 255, 65), remoteBytes = Uint8Array.of(17, 0, 254);
    await writeFuseFile(local, "/entry", localBytes);
    mock.files.set("/entry", remoteBytes.slice());
    const remote = createWebDavFuseFileSystem({ baseUrl, fetch: mock.createFetch(), requestStreamSupport: true });
    assert.equal(await compareEntries(remote, "/entry", local, "/entry"), "unknown");
    const mounted = createMountFuseFileSystem([{ path: "/", core: local, readOnly: false }, { path: "/remote", core: remote, readOnly: false }]);
    const result = direction === "to-remote" ? await runCopy(mounted, "/entry", "/remote/entry") : await runCopy(mounted, "/remote/entry", "/entry");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTSUP/u);
    assert.ok(mock.requests.every(request => request.init.method === "PROPFIND"));
    assert.deepEqual(mock.files.get("/entry"), remoteBytes);
    assert.deepEqual(await readFuseFile(local, "/entry"), localBytes);
  });
}

test("a fixture's independent storage registration is scoped to its own core", async () => {
  const service = new MockDav();
  service.files.set("/file", Uint8Array.of(7));
  const qualified = service.createIsolatedFileSystem({ baseUrl });
  const other = createWebDavFuseFileSystem({ baseUrl, fetch: service.createFetch() });
  const local = createMemoryFuseFileSystem();
  await writeFuseFile(local, "/file", Uint8Array.of(7));
  assert.equal(await compareEntries(qualified, "/file", local, "/file"), "distinct");
  assert.equal(await compareEntries(other, "/file", local, "/file"), "unknown");
  assert.ok(service.requests.every(request => request.init.method === "PROPFIND"));
  assert.deepEqual(service.files.get("/file"), Uint8Array.of(7));
});
