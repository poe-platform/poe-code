import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { runCopy } from "../mount/identity-authority-review/implementation/support.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { compareEntries } from "../public-comparison.js";
import { MockS3Client, createS3FuseFileSystem, createS3Transport } from "../../../src/fs/s3/index.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const text = async (filesystem: ReturnType<typeof createMemoryFuseFileSystem>, path: string) => new TextDecoder().decode(await readFuseFile(filesystem, path, { maxBytes: 1024 }));

test("a cloned S3 HEAD response cannot authorize an overwrite into local storage", { timeout: 5000 }, async () => {
  const service = new MockS3Client({ buckets: ["bucket"] });
  const transport = createS3Transport(service, service.capabilities);
  transport.headObject = async (input, options) => ({ ...await service.headObject(input, options) });
  const remote = createS3FuseFileSystem({ bucket: "bucket", transport });
  const local = createMemoryFuseFileSystem();
  await writeFuseFile(local, "/target", bytes("local sentinel"));
  await writeFuseFile(remote, "/source", bytes("remote source"));
  const first = service.requests.length;
  const mounted = createMountFuseFileSystem([{ path: "/", core: local, readOnly: false }, { path: "/remote", core: remote, readOnly: false }]);
  const result = await runCopy(mounted, "/remote/source", "/target");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/u);
  assert.ok(service.requests.slice(first).every(request => ["headObject", "listObjectsV2"].includes(request.operation)));
  assert.equal(await text(local, "/target"), "local sentinel");
  assert.equal(await text(remote, "/source"), "remote source");
});

test("B2 OPEN serialized SDK metadata lacks cross-backend authority despite faithful content routing", { timeout: 5000 }, async () => {
  const store = new MockS3Client({ buckets: ["bucket"] });
  const transport = createS3Transport(store, store.capabilities);
  transport.headObject = async (input, options) => {
    const response = await store.headObject(input, options);
    return { ...response, ...(response.Metadata ? { Metadata: { ...response.Metadata } } : {}) };
  };
  const remote = createS3FuseFileSystem({ bucket: "bucket", transport });
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/source", bytes("source sentinel"));
  await writeFuseFile(remote, "/target", bytes("old target"));
  const relation = await compareEntries(memory, "/source", remote, "/target");
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/local",core:memory,readOnly:false},{path:"/remote",core:remote,readOnly:false}]);
  const offset = store.requests.length;
  const result = await runCopy(mount, "/local/source", "/remote/target");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/u);
  assert.ok(store.requests.slice(offset).every(request => ["headObject", "listObjectsV2"].includes(request.operation)));
  const target = new TextDecoder().decode(await readFuseFile(remote, "/target", { maxBytes: 1024 }));
  assert.equal(relation, "unknown");
  assert.equal(await text(memory, "/source"), "source sentinel");
  assert.equal(target, "old target");
  assert.deepEqual((await readFuseDirectory(remote, "/")).map(entry => new TextDecoder().decode(entry.name)), ["target"]);
  assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => new TextDecoder().decode(entry.name)), ["source"]);
  console.log(JSON.stringify({ boundary: "OPEN real-provider gap; no positive-workflow credit", relation, status: "ENOTSUP", source: "source sentinel", target }));
});
