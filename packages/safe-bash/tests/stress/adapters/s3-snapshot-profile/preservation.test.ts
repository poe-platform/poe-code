import { mkdirFusePath, readFuseFile, rmdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { FsError } from "../../../../src/contracts/errors.js";
import { MockS3Client, createS3FuseFileSystem } from "../../../../src/fs/s3/index.js";

test("live S3 snapshot removal still fails the unconditional rejection assertion", async () => {
  const bucket = "safe-workflows";
  const mock = new MockS3Client({ buckets: [bucket] });
  const fs = createS3FuseFileSystem({ transport: mock, bucket });
  const nested = "/work/scratch/nested";
  await mkdirFusePath(fs, nested, { recursive: true });
  await writeFuseFile(fs, "/sentinel", new Uint8Array([255, 3]));
  assert.equal((await fs.getattr(fs.root)).snapshotRmdir, true);
  const marker = await mock.headObject({ Bucket: bucket, Key: "work/scratch/nested/" });
  const requestStart = mock.requests.length;
  await assert.rejects(assert.rejects(rmdirFusePath(fs, nested), error => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, "ENOTSUP");
    assert.equal(error.syscall, "rmdir");
    assert.equal(error.path, nested);
    return true;
  }), { code: "ERR_ASSERTION", message: "Missing expected rejection." });
  assert.deepEqual(mock.requests.slice(requestStart).filter(request =>
    ["putObject", "copyObject", "deleteObject"].includes(request.operation)), [
    { operation: "deleteObject", input: { Bucket: bucket, Key: "work/scratch/nested/", IfMatch: marker.ETag } },
  ]);
  await assert.rejects(statFusePath(fs, nested), { code: "ENOENT" });
  for (const path of ["/work", "/work/scratch"]) assert.equal((await statFusePath(fs, path)).type, "directory");
  assert.deepEqual(await readFuseFile(fs, "/sentinel"), new Uint8Array([255, 3]));
});
