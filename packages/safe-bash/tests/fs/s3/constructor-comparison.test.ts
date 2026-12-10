import { compareEntries } from "../public-comparison.js";
import { readFuseDirectory, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { readFuseFile, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { standardCommands } from "../../../src/commands/index.js";
import { FsError } from "../../../src/contracts/errors.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { MockS3Client, createS3FuseFileSystem, createS3Transport } from "../../../src/fs/s3/index.js";
import type { S3HeadOutput } from "../../../src/fs/s3/index.js";
import { Shell } from "../../../src/shell/index.js";

const sourceBytes = new Uint8Array([0, 255, 128, 10, 17]);
const oldBytes = new Uint8Array([7, 0, 8]);

function serialized(output: S3HeadOutput): S3HeadOutput {
  const decoded = JSON.parse(JSON.stringify(output)) as Omit<S3HeadOutput, "LastModified"> & { LastModified?: string };
  const { LastModified, ...rest } = decoded;
  return { ...rest, ...(LastModified === undefined ? {} : { LastModified: new Date(LastModified) }) };
}

async function fixture() {
  const service = new MockS3Client({ buckets: ["bucket"] });
  await service.putObject({ Bucket: "bucket", Key: "root/nested/source", Body: sourceBytes });
  await service.putObject({ Bucket: "bucket", Key: "root/nested/target", Body: oldBytes });
  await service.putObject({ Bucket: "bucket", Key: "root/nested/keep", Body: oldBytes });
  const make = (prefix: string) => {
    const transport = createS3Transport(service, { ...service.capabilities, streamingRead: false, streamingWrite: false });
    transport.headObject = async (input, options) => serialized(await service.headObject(input, options));
    return createS3FuseFileSystem({ bucket: "bucket", prefix, transport });
  };
  const bytes = async (name: string) => (await service.getObject({ Bucket: "bucket", Key: `root/nested/${name}` })).Body;
  return { service, make, bytes };
}

function mount(first: FuseFileSystem, second: FuseFileSystem) {
  return createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/first",core:first,readOnly:false},{path:"/second",core:second,readOnly:false}]);
}

function metadataOnly(service: MockS3Client, offset: number) {
  assert.ok(service.requests.slice(offset).every(request => request.operation === "headObject" || request.operation === "listObjectsV2"));
}

for (const command of ["cp", "mv"] as const) test(`serialized SDK native ${command} refuses unknown inode identity`, async () => {
  const example = await fixture();
  const first = example.make("root");
  const second = example.make("root/nested");
  const filesystem = mount(first, second);
  const offset = example.service.requests.length;
  assert.equal(await compareEntries(filesystem, "/first/nested/./source", filesystem, "/second/source"), "unknown");
  assert.equal(await compareEntries(filesystem, "/first/nested/source", filesystem, "/second/target"), "unknown");
  metadataOnly(example.service, offset);
  const shell = new Shell({ fs: filesystem }).use(standardCommands());
  try {
    const result = await shell.exec(`${command} /first/nested/source /second/target`);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("ENOTSUP"), result.stderr);
  } finally { await shell.dispose(); }
  metadataOnly(example.service, offset);
  assert.deepEqual(await example.bytes("target"), oldBytes);
  assert.deepEqual(await example.bytes("keep"), oldBytes);
  assert.deepEqual(await example.bytes("source"), sourceBytes);
  assert.deepEqual((await readFuseDirectory(second, "/")).map(entry => new TextDecoder().decode(entry.name)), ["keep", "source", "target"]);

});

test("serialized metadata cannot bypass readonly, exclusive creation or a cancelled lookup", async () => {
  const example = await fixture();
  const first = example.make("root/nested");
  const second = example.make("root/nested");
  const offset = example.service.requests.length;
  await assert.rejects(writeFuseFile(createReadOnlyFuseFileSystem(first), "/target", sourceBytes), { code: "EROFS" });
  await assert.rejects(writeFuseFile(second, "/target", sourceBytes, { flag: "wx" }), { code: "EEXIST" });
  const reason = new FsError("EACCES");
  await assert.rejects(compareEntries(first, "/source", second, "/target", { signal: AbortSignal.abort(reason) }), error => error === reason);
  metadataOnly(example.service, offset);
  assert.deepEqual(await example.bytes("target"), oldBytes);
  assert.deepEqual(await example.bytes("source"), sourceBytes);
});

for (const route of ["/remote", "/outer/remote"]) for (const nested of [false, true]) test(`native S3 source removal admission: mount=${route}, nested=${nested}`, async () => {
  const example = await fixture();
  const source = example.make(nested ? "root" : "root/nested");
  const destination = createMemoryFuseFileSystem();
  await writeFuseFile(destination, "/target", oldBytes);
  const filesystem = createMountFuseFileSystem([{path:'/',core:destination,readOnly:false},{path:route,core:source,readOnly:false}]);
  const offset = example.service.requests.length;
  const origin = `${route}/${nested ? "nested/" : ""}source`;
  const shell = new Shell({ fs: filesystem }).use(standardCommands());
  try {
    const existing = await shell.exec("mv " + origin + " /target");
    assert.equal(existing.exitCode, 1);
    assert.match(existing.stderr, /ENOTSUP/u);
    metadataOnly(example.service, offset);
    assert.deepEqual(await readFuseFile(destination, "/target"), oldBytes);
    assert.deepEqual(await example.bytes("source"), sourceBytes);
    const beforeNew = example.service.requests.length;
    const moved = await shell.exec("mv " + origin + " /new");
    if (route === "/remote" && !nested) {
      assert.equal(moved.exitCode, 0, moved.stderr);
      assert.deepEqual(await readFuseFile(destination, "/new"), sourceBytes);
      await assert.rejects(statFusePath(source, "/source"), { code: "ENOENT" });
      assert.ok(example.service.requests.slice(beforeNew).some(request => request.operation === "deleteObject" && "IfMatch" in request.input));
    } else {
      assert.equal(moved.exitCode, 1);
      assert.equal(moved.stderr, `mv: ENOTSUP: conditional source removal unavailable '${origin}'\n`);
      metadataOnly(example.service, beforeNew);
      await assert.rejects(statFusePath(destination, "/new"), { code: "ENOENT" });
      assert.deepEqual(await example.bytes("source"), sourceBytes);
    }
    assert.deepEqual(await example.bytes("keep"), oldBytes);
  } finally { await shell.dispose(); }
});
