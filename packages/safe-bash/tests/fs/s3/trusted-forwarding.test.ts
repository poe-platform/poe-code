import { compareEntries } from "../public-comparison.js";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { readFuseDirectory, readFuseFile, removeFusePath, statFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { FsError } from "../../../src/contracts/errors.js";
import type { FsOptions } from "../../../src/contracts/filesystem.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { MockS3Client, createS3FuseFileSystem, S3ServiceError, createS3Transport } from "../../../src/fs/s3/index.js";
import type { S3Client, S3RequestOptions } from "../../../src/fs/s3/index.js";

const bytes = new Uint8Array([0, 255, 10, 128, 65]);
const previous = new Uint8Array([9, 0, 8]);

function opaque<Client extends object>(client: Client): Client {
  return new Proxy(client, { get(target, property) {
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

function forward(client: MockS3Client): S3Client {
  return {
    headObject: (input, options) => client.headObject(input, options),
    getObject: (input, options) => client.getObject(input, options),
    putObject: (input, options) => client.putObject(input, options),
    deleteObject: (input, options) => client.deleteObject(input, options),
    copyObject: (input, options) => client.copyObject(input, options),
    listObjectsV2: (input, options) => client.listObjectsV2(input, options),
    getObjectStream: (input, options) => client.getObjectStream(input, options),
    putObjectStream: (input, options) => client.putObjectStream(input, options),
  };
}

function mounted(first: FuseFileSystem, second: FuseFileSystem) {
  return createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/first",core:first,readOnly:false},{path:"/second",core:second,readOnly:false}]);
}

for (const route of ["proxy", "manual", "factory-proxy", "factory-manual"] as const) {
  test(`trusted ${route} forwarding preserves shared-map aliases and distinct existing-key copies`, async () => {
    const service = new MockS3Client({ buckets: ["bucket"] });
    const make = (prefix: string) => {
      const client = route.endsWith("proxy") ? opaque(service) : forward(service);
      return createS3FuseFileSystem({ bucket: "bucket", prefix,
        transport: route.startsWith("factory") ? createS3Transport(client, service.capabilities) : client });
    };
    const first = make("root");
    const second = make("root/nested");
    await mkdirFusePath(first, "/nested");
    await writeFuseFile(first, "/nested/source", bytes);
    await writeFuseFile(second, "/target", previous);
    const filesystem = mounted(first, second);
    const offset = service.requests.length;
    assert.equal(await compareEntries(first, "/nested/source", second, "/source"), "same");
    assert.equal(await compareEntries(first, "/nested/source", second, "/target"), "distinct");
    await assert.rejects(filesystem.copyFile("/first/nested/source", "/second/source"), { code: "EINVAL" });
    assert.ok(service.requests.slice(offset).every(request => request.operation === "headObject" || request.operation === "listObjectsV2"));
    assert.deepEqual(await readFuseFile(first, "/nested/source"), bytes);
    assert.deepEqual(await readFuseFile(second, "/target"), previous);
    await filesystem.copyFile("/first/nested/source", "/second/target");
    assert.deepEqual(await readFuseFile(first, "/nested/source"), bytes);
    assert.deepEqual(await readFuseFile(second, "/target"), bytes);
    assert.deepEqual(await readFuseDirectory(second, "/"), [{ name: "source", type: "file" }, { name: "target", type: "file" }]);
  });
}

test("HEAD returned outside a current provider query cannot bind an opaque client", async () => {
  const service = new MockS3Client({ buckets: ["bucket"] });
  await service.putObject({ Bucket: "bucket", Key: "source", Body: bytes });
  await service.putObject({ Bucket: "bucket", Key: "target", Body: previous });
  const unbound = await service.headObject({ Bucket: "bucket", Key: "target" });
  const client = forward(service);
  client.headObject = async input => input.Key === "target" ? unbound : service.headObject(input);
  const first = createS3FuseFileSystem({ bucket: "bucket", transport: opaque(service) });
  const second = createS3FuseFileSystem({ bucket: "bucket", transport: client });
  const offset = service.requests.length;
  assert.equal(await compareEntries(first, "/source", second, "/target"), "unknown");
  await assert.rejects(mounted(first, second).copyFile("/first/source", "/second/target"), { code: "ENOTSUP" });
  assert.ok(service.requests.slice(offset).every(request => request.operation === "headObject" || request.operation === "listObjectsV2"));
  assert.deepEqual(await readFuseFile(first, "/source"), bytes);
  assert.deepEqual(await readFuseFile(first, "/target"), previous);
});

function memoryGateway(memory: ReturnType<typeof createMemoryFuseFileSystem>) {
  const effects: string[] = [];
  const fsOptions = (options?: S3RequestOptions): FsOptions => options?.abortSignal ? { signal: options.abortSignal } : {};
  const client: S3Client = {
    async headObject(input, options) {
      if (input.Key.endsWith("/")) throw new S3ServiceError("NoSuchKey", 404);
      const stat = await statFusePath(memory, `/${input.Key}`, fsOptions(options));
      return { ContentLength: stat.size, LastModified: new Date(stat.mtimeMs) };
    },
    async getObject(input, options) {
      effects.push("GET");
      const body = await readFuseFile(memory, `/${input.Key}`, fsOptions(options));
      return { Body: body, ContentLength: body.length };
    },
    async putObject(input, options) {
      if (input.IfMatch !== undefined) throw new S3ServiceError("NotImplemented", 501);
      effects.push("PUT");
      await writeFuseFile(memory, `/${input.Key}`, input.Body, { ...fsOptions(options), flag: input.IfNoneMatch === "*" ? "wx" : "w" });
      return {};
    },
    async deleteObject(input, options) {
      if (input.IfMatch !== undefined) throw new S3ServiceError("NotImplemented", 501);
      effects.push("DELETE");
      await removeFusePath(memory, `/${input.Key}`, fsOptions(options));
      return {};
    },
    async copyObject() { throw new S3ServiceError("NotImplemented", 501); },
    async listObjectsV2(input, options) {
      const entries = await readFuseDirectory(memory, "/", fsOptions(options));
      return { IsTruncated: false, Contents: await Promise.all(entries.filter(entry => entry.name.startsWith(input.Prefix ?? ""))
        .map(async entry => ({ Key: entry.name, Size: (await statFusePath(memory, `/${entry.name}`, fsOptions(options))).size }))) };
    },
  };
  return { filesystem: createS3FuseFileSystem({ bucket: "memory", transport: client }), effects };
}

for (const identity of ["actual-memory-tuples", "unbound-metadata"] as const) {
  test(`legitimate Memory gateway ${identity} preserves aliases and only copies proven distinct entries`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/source", bytes);
    await writeFuseFile(memory, "/target", previous);
    const { filesystem: gateway, effects } = memoryGateway(memory);
    if (identity === "actual-memory-tuples") gateway.stat = (path, options) => statFusePath(memory, path, options);
    const filesystem = mounted(memory, gateway);
    assert.equal(await compareEntries(gateway, "/source", memory, "/source"), identity === "actual-memory-tuples" ? "same" : "unknown");
    await assert.rejects(filesystem.copyFile("/first/source", "/second/source"), { code: identity === "actual-memory-tuples" ? "EINVAL" : "ENOTSUP" });
    assert.deepEqual(effects, []);
    assert.deepEqual(await readFuseFile(memory, "/source"), bytes);
    if (identity === "actual-memory-tuples") {
      await filesystem.copyFile("/first/source", "/second/target");
      assert.deepEqual(effects, ["PUT"]);
      assert.deepEqual(await readFuseFile(memory, "/target"), bytes);
    } else {
      await assert.rejects(filesystem.copyFile("/first/source", "/second/target"), (error: unknown) => error instanceof FsError && error.code === "ENOTSUP");
      assert.deepEqual(effects, []);
      assert.deepEqual(await readFuseFile(memory, "/target"), previous);
    }
    assert.deepEqual(await readFuseFile(memory, "/source"), bytes);
    assert.deepEqual(await readFuseDirectory(memory, "/"), [{ name: "source", type: "file" }, { name: "target", type: "file" }]);
  });
}
