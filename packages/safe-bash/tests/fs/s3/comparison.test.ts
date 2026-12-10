import { compareEntries } from "../public-comparison.js";
import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { standardCommands } from "../../../src/commands/index.js";
import { FsError } from "../../../src/contracts/errors.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";

import type { S3Client,S3HeadOutput,S3RequestOptions } from "../../../src/fs/s3/index.js";
import { MockS3Client,createS3FuseFileSystem,S3ServiceError,createS3Transport } from "../../../src/fs/s3/index.js";
import { Shell } from "../../../src/shell/index.js";

const bytes = new Uint8Array([0, 255, 128, 10, 65]);
const oldBytes = new Uint8Array([9, 0, 8]);
function opaque<Client extends object>(client: Client): Client {
  return new Proxy(client, { get(target, property) {
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}
function adapter(client: S3Client, prefix = "root", bucket = "bucket") {
  return createS3FuseFileSystem({ bucket, prefix, transport: client, allowNonAtomicRename: false });
}
function mounted(left: FuseFileSystem, right: FuseFileSystem) {
  return createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:left,readOnly:false},{path:"/right",core:right,readOnly:false}]);
}
function metadataOnly(client: MockS3Client, start: number) {
  const requests = client.requests.slice(start);
  assert.ok(requests.length > 0);
  assert.ok(requests.every(request => ["headObject", "listObjectsV2"].includes(request.operation)));
  return requests;
}

for (const route of ["direct", "transport", "transport-chain"] as const) test(`fresh provider authority survives ${route} clients and overlapping prefixes`, async () => {
  const service = new MockS3Client({ buckets: ["bucket"] });
  const client = () => route === "direct" ? service : route === "transport" ? createS3Transport(service, service.capabilities)
    : createS3Transport(createS3Transport(service, service.capabilities), service.capabilities);
  const left = adapter(client());
  const right = adapter(client(), "root/nested");
  await mkdirFusePath(left, "/nested");
  await writeFuseFile(left, "/nested/file", bytes);
  await writeFuseFile(right, "/other", bytes);
  const start = service.requests.length;
  assert.equal(await compareEntries(left, "/nested/file", right, "/file"), "same");
  assert.equal(await compareEntries(left, "/nested/./file", right, "/other"), "distinct");
  assert.equal(await compareEntries(right, "/other", left, "/nested/file"), "distinct");
  metadataOnly(service, start);
  assert.equal((await statFusePath(left, "/nested/file")).identityScope, undefined);
  assert.deepEqual(await readFuseFile(right, "/file", { maxBytes: 64 }), bytes);
});

test("distinct actual private stores and buckets are disjoint even with equal labels/content", async () => {
  const service = new MockS3Client({ buckets: ["bucket", "other"] });
  const second = new MockS3Client({ buckets: ["bucket"] });
  const left = adapter(createS3Transport(service, service.capabilities));
  const otherBucket = adapter(createS3Transport(service, service.capabilities), "root", "other");
  const otherStore = adapter(createS3Transport(second, second.capabilities));
  for (const fs of [left, otherBucket, otherStore]) await writeFuseFile(fs, "/file", bytes);
  const start = service.requests.length;
  const secondStart = second.requests.length;
  assert.equal(await compareEntries(left, "/file", otherBucket, "/file"), "distinct");
  assert.equal(await compareEntries(left, "/file", otherStore, "/file"), "distinct");
  metadataOnly(service, start);
  metadataOnly(second, secondStart);
});

for (const mode of ["clone", "manufacture", "replay", "wrong-key"] as const) test(`unqualified ${mode} metadata stays unknown without mutation`, async () => {
  const service = new MockS3Client({ buckets: ["bucket"] });
  const left = adapter(service);
  await writeFuseFile(left, "/source", bytes);
  await writeFuseFile(left, "/target", oldBytes);
  let replay: S3HeadOutput | undefined;
  const transport = createS3Transport(service, service.capabilities);
  transport.headObject = async (input, options) => {
    if (!input.Key.endsWith("target")) return service.headObject(input, options);
    if (mode === "replay" && replay) return replay;
    const output = await service.headObject(mode === "wrong-key" ? { ...input, Key: "root/source" } : input, options);
    if (mode === "clone") return { ...output };
    if (mode === "manufacture") return { ContentLength: oldBytes.length, ETag: '"manufactured"' };
    if (mode === "replay") replay = output;
    return output;
  };
  const right = adapter(transport);
  if (mode === "replay") await statFusePath(right, "/target");
  const start = service.requests.length;
  assert.equal(await compareEntries(left, "/source", right, "/target"), "unknown");
  metadataOnly(service, start);
  await assert.rejects(mounted(left, right).copyFile("/left/source", "/right/target"), { code: "ENOTSUP" });
  assert.deepEqual(await readFuseFile(left, "/source", { maxBytes: 64 }), bytes);
  assert.deepEqual(await readFuseFile(left, "/target", { maxBytes: 64 }), oldBytes);
});

for (const code of ["AccessDenied", "InternalError", "NoSuchKey"] as const) test(`provider ${code} propagates before querying peer`, async () => {
  let fail = false;
  const service = new MockS3Client({ buckets: ["bucket"], authorize(request) {
    if (fail && request.operation === "headObject" && "Key" in request.input && request.input.Key === "root/file") {
      throw new S3ServiceError(code, code === "AccessDenied" ? 403 : code === "NoSuchKey" ? 404 : 500);
    }
  } });
  const peerService = new MockS3Client({ buckets: ["bucket"] });
  const fs = adapter(opaque(service));
  const peer = adapter(opaque(peerService));
  await writeFuseFile(fs, "/file", bytes);
  await writeFuseFile(peer, "/file", oldBytes);
  fail = true;
  const start = peerService.requests.length;
  await assert.rejects(compareEntries(fs, "/file", peer, "/file"), { code: code === "AccessDenied" ? "EACCES" : code === "NoSuchKey" ? "ENOENT" : "EIO" });
  assert.equal(peerService.requests.length, start);
});

test("comparison forwards signal, propagates abort reasons and never starts peer after abort", async () => {
  const controller = new AbortController();
  const reason = new FsError("ENOENT");
  let abort = false;
  const service = new MockS3Client({ buckets: ["bucket"], authorize(request) {
    if (abort && request.operation === "headObject") controller.abort(reason);
  } });
  const peerService = new MockS3Client({ buckets: ["bucket"] });
  const seen: S3RequestOptions[] = [];
  const transport = createS3Transport(service, service.capabilities);
  transport.headObject = (input, options) => { if (options) seen.push(options); return service.headObject(input, options); };
  const fs = adapter(transport);
  const peer = adapter(peerService);
  await writeFuseFile(fs, "/file", bytes);
  await writeFuseFile(peer, "/file", bytes);
  seen.length = 0;
  await compareEntries(fs, "/file", peer, "/file", { signal: controller.signal });
  assert.ok(seen.length > 0);
  assert.ok(seen.every(options => options.abortSignal === controller.signal));
  abort = true;
  const start = peerService.requests.length;
  await assert.rejects(compareEntries(fs, "/file", peer, "/file", { signal: controller.signal }), error => error === reason);
  assert.equal(peerService.requests.length, start);
  const all = service.requests.length;
  await assert.rejects(compareEntries(fs, "/file", peer, "/file", { signal: controller.signal }), error => error === reason);
  assert.equal(service.requests.length, all);
});

for (const action of ["copy", "mv"] as const) test(`shared-service existing-target ${action} preserves its identity contract`, async () => {
  const service = new MockS3Client({ buckets: ["bucket"] });
  const left = adapter(createS3Transport(service, service.capabilities));
  const right = adapter(createS3Transport(service, service.capabilities));
  await writeFuseFile(left, "/source", bytes);
  await writeFuseFile(right, "/target", oldBytes);
  await writeFuseFile(left, "/keep", oldBytes);
  const fs = mounted(left, right);
  const offset = service.requests.length;
  if (action === "copy") await fs.copyFile("/left/source", "/right/target");
  else {
    const shell = new Shell({ fs: fs }).use(standardCommands());
    try {
      const result = await shell.exec("mv /left/source /right/target");
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "mv: ENOTSUP: operation not supported '/left/source' -> '/right/target'\n");
      metadataOnly(service, offset);
    } finally { await shell.dispose(); }
  }
  assert.deepEqual(await readFuseFile(right, "/target", { maxBytes: 64 }), action === "mv" ? oldBytes : bytes);
  assert.deepEqual(await readFuseFile(left, "/keep", { maxBytes: 64 }), oldBytes);
  assert.deepEqual(await readFuseFile(left, "/source", { maxBytes: 64 }), bytes);
  assert.deepEqual(await readFuseDirectory(left, "/"), ["keep", "source", "target"].map(name => ({ name, type: "file" })));

});

test("recognized aliases reject before GET/mutation; readonly destination remains readonly", async () => {
  const service = new MockS3Client({ buckets: ["bucket"] });
  const left = adapter(createS3Transport(service, service.capabilities));
  const right = adapter(createS3Transport(service, service.capabilities));
  await writeFuseFile(left, "/source", bytes);
  await writeFuseFile(right, "/target", oldBytes);
  const start = service.requests.length;
  await assert.rejects(mounted(left, right).copyFile("/left/source", "/right/source"), { code: "EINVAL" });
  metadataOnly(service, start);
  await assert.rejects(mounted(left, createReadOnlyFuseFileSystem(right)).copyFile("/left/source", "/right/target"), { code: "EROFS" });
  assert.deepEqual(await readFuseFile(left, "/source", { maxBytes: 64 }), bytes);
  assert.deepEqual(await readFuseFile(right, "/target", { maxBytes: 64 }), oldBytes);
});

for (const operation of ["headObject", "getObject", "putObject", "deleteObject", "copyObject", "listObjectsV2", "getObjectStream", "putObjectStream"] as const) {
  test(`faithful ${operation} method replacement preserves the actual entry binding`, async () => {
    const service = new MockS3Client({ buckets: ["bucket"] });
    const known = adapter(service);
    await writeFuseFile(known, "/file", bytes);
    const transport = createS3Transport(service, service.capabilities);
    const forwarded = createS3Transport(transport, service.capabilities);
    const peer = adapter(forwarded);
    assert.equal(await compareEntries(known, "/file", peer, "/file"), "same");
    Object.defineProperty(transport, operation, { value: service[operation]!.bind(service), configurable: true });
    assert.equal(await compareEntries(known, "/file", peer, "/file"), "same");
  });
}

test("faithful method replacement during peer metadata work preserves actual distinct stores", async () => {
  const service = new MockS3Client({ buckets: ["bucket"] });
  const transport = createS3Transport(service, service.capabilities);
  let change = false;
  const peerService = new MockS3Client({ buckets: ["bucket"], authorize(request) {
    if (change && request.operation === "headObject") transport.getObject = service.getObject.bind(service);
  } });
  const fs = adapter(transport);
  const peer = adapter(peerService);
  await writeFuseFile(fs, "/file", bytes);
  await writeFuseFile(peer, "/file", bytes);
  assert.equal(await compareEntries(fs, "/file", peer, "/file"), "distinct");
  change = true;
  assert.equal(await compareEntries(fs, "/file", peer, "/file"), "distinct");
});

test("faithful opaque client alias copy is EINVAL and exact-byte preserving before body work", async () => {
  const service = new MockS3Client({ buckets: ["bucket"] });
  const left = adapter(opaque(service));
  const right = adapter(opaque(service));
  await writeFuseFile(left, "/source", bytes);
  const start = service.requests.length;
  await assert.rejects(mounted(left, right).copyFile("/left/source", "/right/source"), { code: "EINVAL" });
  metadataOnly(service, start);
  assert.deepEqual(await readFuseFile(left, "/source", { maxBytes: 64 }), bytes);
  assert.deepEqual(await readFuseDirectory(left, "/"), [{ name: "source", type: "file" }]);
});
