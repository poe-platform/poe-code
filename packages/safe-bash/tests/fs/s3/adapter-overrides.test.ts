import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { standardCommands } from "../../../src/commands/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { MockS3Client, createS3FuseFileSystem, createS3Transport } from "../../../src/fs/s3/index.js";
import { Shell } from "../../../src/shell/index.js";
import { compareEntries } from "../public-comparison.js";

const original = new Uint8Array([0, 255, 17, 128, 10]);
const marker = new Uint8Array([33, 0, 34]);

for (const streaming of [false, true]) test(`an unregistered ${streaming ? "streaming" : "buffered"} S3 wrapper refuses replacement before data hooks`, async () => {
  const service = new MockS3Client({ buckets: ["bucket"] });
  const transport = createS3Transport(service, { ...service.capabilities, streamingRead: streaming, streamingWrite: streaming });
  const native = createS3FuseFileSystem({ transport, bucket: "bucket" });
  await writeFuseFile(native, "/source", original);
  await writeFuseFile(native, "/target", marker);
  const effects: string[] = [];
  const decorated: FuseFileSystem = {
    ...native,
    async read(...args) { effects.push("read"); return native.read(...args); },
    async write(...args) { effects.push("write"); return native.write!(...args); },
    async publish(...args) { effects.push("publish"); return native.publish!(...args); },
  };
  const fs = createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/original", core: native, readOnly: false },
    { path: "/decorated", core: decorated, readOnly: false },
  ]);
  const offset = service.requests.length;
  const shell = new Shell({ fs }).use(standardCommands());
  try {
    for (const target of ["source", "target"]) {
      assert.equal(await compareEntries(native, "/source", decorated, "/" + target), "unknown");
      const result = await shell.exec("cp /original/source /decorated/" + target);
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /ENOTSUP/u);
    }
  } finally { await shell.dispose(); }
  assert.deepEqual(effects, []);
  assert.ok(service.requests.slice(offset).every(request => ["headObject", "listObjectsV2"].includes(request.operation)));
  assert.deepEqual(await readFuseFile(native, "/source"), original);
  assert.deepEqual(await readFuseFile(native, "/target"), marker);
});
