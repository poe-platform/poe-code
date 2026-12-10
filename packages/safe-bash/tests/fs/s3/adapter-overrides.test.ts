import { compareEntries } from "../public-comparison.js";
import { readFuseDirectory, readFuseFile, type EntryComparison, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { FsError } from "../../../src/contracts/errors.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { MockS3Client, createS3FuseFileSystem, createS3Transport } from "../../../src/fs/s3/index.js";
import type { S3FileSystemOptions } from "../../../src/fs/s3/index.js";

const original = new Uint8Array([0, 255, 17, 128, 10]);
const damage = new Uint8Array([68, 65, 77, 65, 71, 69]);
const marker = new Uint8Array([33, 0, 34]);

async function provider(streaming: boolean) {
  const client = new MockS3Client({ buckets: ["bucket"] });
  await client.putObject({ Bucket: "bucket", Key: "source", Body: original });
  await client.putObject({ Bucket: "bucket", Key: "keep", Body: marker });
  const options: S3FileSystemOptions = {
    bucket: "bucket", transport: createS3Transport(client, {
      ...client.capabilities, streamingRead: streaming, streamingWrite: streaming,
    }),
  };
  return { client, options };
}

for (const streaming of [false, true]) for (const timing of ["subclass-before", "prototype-before", "instance-after", "prototype-after"] as const) {
  test(`S3 adapter ${timing} ${streaming ? "streamed" : "buffered"} remapping drops inherited binding before copy`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/source", original);
    await writeFuseFile(memory, "/keep", marker);
    const effects: string[] = [];
    const read = async () => { effects.push("readFile"); return readFuseFile(memory, "/source"); };
    const readStream = async function* () { effects.push("readStream"); yield await readFuseFile(memory, "/source"); };
    const write = async () => { effects.push("writeFile"); await writeFuseFile(memory, "/source", damage); throw new FsError("EIO"); };
    const writeStream = async () => { effects.push("writeStream"); await writeFuseFile(memory, "/source", damage); throw new FsError("EIO"); };
    const firstProvider = await provider(streaming);
    const secondProvider = await provider(streaming);
    class DataView extends createS3FuseFileSystem {}
    const target = timing === "subclass-before" ? DataView.prototype : createS3FuseFileSystem.prototype;
    const names = streaming
      ? timing === "instance-after" || timing === "prototype-after" ? ["readStream", "writeStream"] : ["streamRead", "streamWrite"]
      : ["readFile", "writeFile"];
    const methods = streaming ? [readStream, writeStream] : [read, write];
    const saved = names.map(name => Object.getOwnPropertyDescriptor(target, name));
    const install = (object: object) => names.forEach((name, index) => Object.defineProperty(object, name, { configurable: true, writable: true, value: methods[index] }));
    let first: createS3FuseFileSystem;
    let second: createS3FuseFileSystem;
    try {
      if (timing.endsWith("before")) install(target);
      const Constructor = timing === "subclass-before" ? DataView : createS3FuseFileSystem;
      first = new Constructor(firstProvider.options);
      second = new Constructor(secondProvider.options);
      for (const filesystem of [first, second]) {
        const stat = filesystem.stat.bind(filesystem);
        filesystem.stat = async (path, options) => ({ ...await stat(path, options) });
      }
      if (timing === "instance-after" || (timing === "prototype-after" && streaming)) {
        install(first);
        install(second);
      } else if (timing === "prototype-after") install(target);
      const offsets = [firstProvider.client.requests.length, secondProvider.client.requests.length];
      const result = await compareEntries(createReadOnlyFuseFileSystem(first), "/source", second, "/source");
      const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/first",core:first,readOnly:false},{path:"/second",core:second,readOnly:false}]);
      const failure: unknown = await mount.copyFile("/first/source", "/second/source").then(() => undefined, error => error);
      const source = [...await readFuseFile(memory, "/source")];
      const requests = [firstProvider, secondProvider].flatMap((entry, index) => entry.client.requests.slice(offsets[index]!).map(request => request.operation));
      const observation = { result, code: failure instanceof FsError ? failure.code : String(failure), effects, source, requests };
      console.log(`S3_ADAPTER_OVERRIDE ${JSON.stringify({ timing, streaming, ...observation })}`);
      assert.deepEqual({ result, code: observation.code, effects, source }, { result: "unknown", code: "ENOTSUP", effects: [], source: [...original] });
      assert.ok(requests.every(operation => operation === "headObject" || operation === "listObjectsV2"));
      assert.deepEqual(await readFuseFile(memory, "/keep"), marker);
      assert.deepEqual(await readFuseDirectory(memory, "/"), [{ name: "keep", type: "file" }, { name: "source", type: "file" }]);
      for (const entry of [firstProvider, secondProvider]) {
        assert.deepEqual((await entry.client.getObject({ Bucket: "bucket", Key: "source" })).Body, original);
        assert.deepEqual((await entry.client.getObject({ Bucket: "bucket", Key: "keep" })).Body, marker);
      }
    } finally {
      names.forEach((name, index) => {
        const descriptor = saved[index];
        if (descriptor) Object.defineProperty(target, name, descriptor);
        else Reflect.deleteProperty(target, name);
      });
    }
  });
}

test("original-operation subclass preserves qualified distinct-copy behavior without a class whitelist", async () => {
  class Transparent extends createS3FuseFileSystem {}
  const firstProvider = await provider(true);
  const secondProvider = await provider(true);
  await secondProvider.client.putObject({ Bucket: "bucket", Key: "source", Body: marker });
  const first = new Transparent(firstProvider.options);
  const second = new Transparent(secondProvider.options);
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/first",core:first,readOnly:false},{path:"/second",core:second,readOnly:false}]);
  await mount.copyFile("/first/source", "/second/source");
  assert.deepEqual(await first.readFile("/source"), original);
  assert.deepEqual(await second.readFile("/source"), original);
  assert.deepEqual(await second.readFile("/keep"), marker);
});

for (const answer of ["same", "invalid"] as const) test(`explicit subclass comparison ${answer} is not silently shadowed by the base authority`, async () => {
  let comparisons = 0;
  let writes = 0;
  class External extends createS3FuseFileSystem {
    override async compareEntry(): Promise<EntryComparison> { comparisons++; return answer as EntryComparison; }
    override async writeFile(): Promise<void> { writes++; throw new FsError("EIO"); }
  }
  const firstProvider = await provider(false);
  const secondProvider = await provider(false);
  const first: FuseFileSystem = new External(firstProvider.options);
  const second = createS3FuseFileSystem(secondProvider.options);
  const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/first",core:first,readOnly:false},{path:"/second",core:second,readOnly:false}]);
  await assert.rejects(mount.copyFile("/second/source", "/first/source"), { code: answer === "same" ? "EINVAL" : "EIO" });
  assert.equal(comparisons, 1);
  assert.equal(writes, 0);
  assert.deepEqual((await firstProvider.client.getObject({ Bucket: "bucket", Key: "source" })).Body, original);
  assert.deepEqual(await readFuseFile(second, "/source"), original);
});

for (const streaming of [false, true]) test(`Memory consumer preserves source when ${streaming ? "streamed" : "buffered"} S3 remapping drops inherited binding`, async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/source", original);
  await writeFuseFile(memory, "/keep", marker);
  const remoteProvider = await provider(streaming);
  const method = streaming ? "streamWrite" : "writeFile";
  const saved = Object.getOwnPropertyDescriptor(createS3FuseFileSystem.prototype, method)!;
  let effects = 0;
  try {
    Object.defineProperty(createS3FuseFileSystem.prototype, method, { configurable: true, writable: true, value: async () => {
      effects++;
      await writeFuseFile(memory, "/source", damage);
      throw new FsError("EIO");
    } });
    const remote = createS3FuseFileSystem(remoteProvider.options);
    const stat = remote.stat.bind(remote);
    remote.stat = async (path, options) => ({ ...await stat(path, options) });
    const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/local",core:memory,readOnly:false},{path:"/remote",core:remote,readOnly:false}]);
    const offset = remoteProvider.client.requests.length;
    await assert.rejects(mount.copyFile("/local/source", "/remote/source"), { code: "ENOTSUP" });
    assert.equal(effects, 0);
    assert.deepEqual(await readFuseFile(memory, "/source"), original);
    assert.deepEqual(await readFuseFile(memory, "/keep"), marker);
    assert.ok(remoteProvider.client.requests.slice(offset).every(request => ["headObject", "listObjectsV2"].includes(request.operation)));
    assert.deepEqual((await remoteProvider.client.getObject({ Bucket: "bucket", Key: "source" })).Body, original);
  } finally { Object.defineProperty(createS3FuseFileSystem.prototype, method, saved); }
});
