import { readFuseFile, readFuseFileStream, removeFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { runCopy } from "../mount/identity-authority-review/implementation/support.js";
import { isFsError } from "../../../src/contracts/errors.js";
import { MockS3Client, createS3FuseFileSystem, S3ServiceError } from "../../../src/fs/s3/index.js";

const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);

test("absent-target publication preserves a destination created during upload", async () => {
  let armed = false;
  const client = new MockS3Client({ buckets: ["bucket"], async authorize(request) {
    if (armed && request.operation === "putObject" && "Key" in request.input && request.input.Key === "mount/target") {
      armed = false;
      await client.putObject({ Bucket: "bucket", Key: "mount/target", Body: bytes("winner") });
    }
  } });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket", prefix: "mount" });
  await writeFuseFile(fs, "/source", bytes("source"));
  armed = true;
  await assert.rejects(fs.publish!(fs.root, bytes("target"), readFuseFileStream(fs, "/source"), { expected: null }),
    error => isFsError(error, "EAGAIN"));
  assert.deepEqual(await readFuseFile(fs, "/target"), bytes("winner"));
  assert.deepEqual(await readFuseFile(fs, "/source"), bytes("source"));
});

for (const createDestination of [false, true]) {
  test(`copy rejects a changed source ETag; concurrent destination: ${createDestination}`, async () => {
    let armed = false;
    const client = new MockS3Client({ buckets: ["bucket"], async authorize(request) {
      if (armed && request.operation === "getObject") {
        armed = false;
        await client.putObject({ Bucket: "bucket", Key: "source", Body: bytes("changed source") });
        if (createDestination) await client.putObject({ Bucket: "bucket", Key: "target", Body: bytes("winner") });
      }
    } });
    const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
    await writeFuseFile(fs, "/source", bytes("original"));
    armed = true;
    const result = await runCopy(fs, "/source", "/target");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /EAGAIN/);
    assert.deepEqual(await readFuseFile(fs, "/source"), bytes("changed source"));
    if (createDestination) assert.deepEqual(await readFuseFile(fs, "/target"), bytes("winner"));
    else await assert.rejects(statFusePath(fs, "/target"), error => isFsError(error, "ENOENT"));
  });
}

test("publication recognizes HTTP-only 412 failures without an AWS error name", async () => {
  let armed = true;
  const client = new MockS3Client({ buckets: ["bucket"], async authorize(request) {
    if (armed && request.operation === "putObject") {
      armed = false;
      await client.putObject({ Bucket: "bucket", Key: "target", Body: bytes("winner") });
      throw { $metadata: { httpStatusCode: 412 } };
    }
  } });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  await assert.rejects(fs.publish!(fs.root, bytes("target"), (async function* () { yield bytes("loser"); })(), { expected: null }),
    error => isFsError(error, "EAGAIN"));
  assert.deepEqual(await readFuseFile(fs, "/target"), bytes("winner"));
});

test("publication retains a 409 conflict without diagnostic HEAD requests", async () => {
  let attempted = false;
  const client = new MockS3Client({ buckets: ["bucket"], authorize(request) {
    if (request.operation === "putObject") {
      attempted = true;
      throw new S3ServiceError("ConditionalRequestConflict", 409);
    }
    if (attempted && request.operation === "headObject") assert.fail("409 must not trigger diagnostic HEAD requests");
  } });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  await assert.rejects(fs.publish!(fs.root, bytes("target"), (async function* () { yield bytes("loser"); })(), { expected: null }),
    error => isFsError(error, "EAGAIN"));
});

test("copy source-precondition failures preserve an existing destination", async () => {
  let armed = false;
  const client = new MockS3Client({ buckets: ["bucket"], async authorize(request) {
    if (armed && request.operation === "getObject") {
      armed = false;
      await client.putObject({ Bucket: "bucket", Key: "source", Body: bytes("changed") });
    }
  } });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  await writeFuseFile(fs, "/source", bytes("original"));
  await writeFuseFile(fs, "/target", bytes("retained"));
  armed = true;
  const result = await runCopy(fs, "/source", "/target");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EAGAIN/);
  assert.deepEqual(await readFuseFile(fs, "/target"), bytes("retained"));
});

test("publication guards only the target key, not concurrent target/child creation", async () => {
  let armed = false;
  const client = new MockS3Client({ buckets: ["bucket"], async authorize(request) {
    if (armed && request.operation === "putObject" && "Key" in request.input && request.input.Key === "mount/target") {
      armed = false;
      await client.putObject({ Bucket: "bucket", Key: "mount/target/child", Body: bytes("concurrent child") });
    }
  } });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket", prefix: "mount" });
  await writeFuseFile(fs, "/source", bytes("original"));
  armed = true;
  const published = await fs.publish!(fs.root, bytes("target"), readFuseFileStream(fs, "/source"), { expected: null });
  await fs.forget(published.ino, 1);
  assert.deepEqual((await client.getObject({ Bucket: "bucket", Key: "mount/target" })).Body, bytes("original"));
  assert.deepEqual((await client.getObject({ Bucket: "bucket", Key: "mount/target/child" })).Body, bytes("concurrent child"));
  await assert.rejects(statFusePath(fs, "/target"), error => isFsError(error, "ENOTSUP"));
  await assert.rejects(removeFusePath(fs, "/target", { recursive: true }), error => isFsError(error, "ENOTSUP"));
  assert.equal(client.requests.some(request => request.operation === "deleteObject"), false);
});

test("exclusive creation also has no namespace-wide isolation", async () => {
  let injecting = false;
  const client = new MockS3Client({ buckets: ["bucket"], async authorize(request) {
    if (!injecting && request.operation === "putObject" && "Key" in request.input && request.input.Key === "target") {
      injecting = true;
      await client.putObject({ Bucket: "bucket", Key: "target/child", Body: bytes("concurrent child") });
    }
  } });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  await writeFuseFile(fs, "/target", bytes("new file"), { flag: "wx" });
  await assert.rejects(statFusePath(fs, "/target"), error => isFsError(error, "ENOTSUP"));
  assert.deepEqual((await client.getObject({ Bucket: "bucket", Key: "target" })).Body, bytes("new file"));
  assert.deepEqual((await client.getObject({ Bucket: "bucket", Key: "target/child" })).Body, bytes("concurrent child"));
});
