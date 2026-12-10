import { compareEntries } from "../public-comparison.js";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { readFuseDirectory, readFuseFile, removeFusePath, statFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { standardCommands } from "../../../src/commands/index.js";
import { Shell } from "../../../src/shell/index.js";
import type { FsOptions } from "../../../src/contracts/filesystem.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { MockS3Client, createS3FuseFileSystem, S3ServiceError, createS3Transport } from "../../../src/fs/s3/index.js";
import type { S3Client, S3RequestOptions, S3Transport } from "../../../src/fs/s3/index.js";

const bytes = new Uint8Array([0, 255, 10, 128, 65]);
const previous = new Uint8Array([9, 0, 8]);

function opaque<Client extends object>(client: Client): Client {
  return new Proxy(client, { get(target, property) {
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

function forward(client: MockS3Client): S3Transport {
  return {
    capabilities: client.capabilities,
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

async function execute(fs: FuseFileSystem, command: string) {
  const shell = new Shell({ fs }).use(standardCommands());
  try { return await shell.exec(command); }
  finally { await shell.dispose(); }
}

function mounted(first: FuseFileSystem, second: FuseFileSystem) {
  return createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/first",core:first,readOnly:false},{path:"/second",core:second,readOnly:false}]);
}

for (const route of ["proxy", "manual", "factory-proxy", "factory-manual"] as const) {
  test(`${route} forwarding distinguishes registration from shared backing bytes`, async () => {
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
    assert.equal(await compareEntries(first, "/nested/source", second, "/source"), "unknown");
    assert.equal(await compareEntries(first, "/nested/source", second, "/target"), "unknown");
    const denied = await execute(filesystem, "cp /first/nested/source /second/source");
    assert.equal(denied.exitCode, 1);
    assert.match(denied.stderr, /ENOTSUP/u);
    assert.ok(service.requests.slice(offset).every(request => request.operation === "headObject" || request.operation === "listObjectsV2"));
    assert.deepEqual(await readFuseFile(first, "/nested/source"), bytes);
    assert.deepEqual(await readFuseFile(second, "/target"), previous);
    const copied = await execute(mounted(second, second), "cp /first/source /second/target");
    assert.equal(copied.exitCode, 0, copied.stderr);
    assert.deepEqual(await readFuseFile(first, "/nested/source"), bytes);
    assert.deepEqual(await readFuseFile(second, "/target"), bytes);
    assert.deepEqual((await readFuseDirectory(second, "/")).map(entry => new TextDecoder().decode(entry.name)), ["source", "target"]);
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
  const denied = await execute(mounted(first, second), "cp /first/source /second/target");
  assert.equal(denied.exitCode, 1);
  assert.match(denied.stderr, /ENOTSUP/u);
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
      return { ContentLength: Number(stat.size), LastModified: new Date(Number(stat.mtimeNs! / 1_000_000n)) };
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
      const names = entries.map(entry => new TextDecoder().decode(entry.name)).filter(name => name.startsWith(input.Prefix ?? ""));
      return { IsTruncated: false, Contents: await Promise.all(names.map(async name => ({
        Key: name, Size: Number((await statFusePath(memory, "/" + name, fsOptions(options))).size),
      }))) };
    },
  };
  return { filesystem: createS3FuseFileSystem({ bucket: "memory", transport: client }), effects };
}

test("a gateway into the same memory store refuses alias and existing target copies before body work", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/source", bytes);
  await writeFuseFile(memory, "/target", previous);
  const { filesystem: gateway, effects } = memoryGateway(memory);
  const filesystem = mounted(memory, gateway);
  for (const target of ["source", "target"]) {
    assert.equal(await compareEntries(memory, "/source", gateway, "/" + target), "unknown");
    const denied = await execute(filesystem, "cp /first/source /second/" + target);
    assert.equal(denied.exitCode, 1);
    assert.match(denied.stderr, /ENOTSUP/u);
  }
  assert.deepEqual(effects, []);
  assert.deepEqual(await readFuseFile(memory, "/source"), bytes);
  assert.deepEqual(await readFuseFile(memory, "/target"), previous);
  assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => new TextDecoder().decode(entry.name)), ["source", "target"]);
});
