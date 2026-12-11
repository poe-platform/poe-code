import { accessFusePath, mkdirFusePath, readFuseFile, renameFusePath, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { isFsError } from "../../../src/contracts/errors.js";
import type { ErrnoCode } from "../../../src/contracts/errors.js";
import { toByteSource } from "../../../src/contracts/io.js";
import { MockS3Client, createS3FuseFileSystem, S3RenameError, S3ServiceError, createS3Transport } from "../../../src/fs/s3/index.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const errno = (code: ErrnoCode) => (error: unknown) => isFsError(error, code);

for (const existing of [false, true]) {
  test(`rename guards a destination ${existing ? "replacement" : "creation"} after preflight`, async () => {
    let armed = false;
    const client = new MockS3Client({ buckets: ["bucket"], async authorize(request) {
      if (armed && request.operation === "copyObject") {
        armed = false;
        await client.putObject({ Bucket: "bucket", Key: "destination", Body: bytes("concurrent winner") });
      }
    } });
    const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
    await writeFuseFile(fs, "/source", bytes("source"));
    if (existing) await writeFuseFile(fs, "/destination", bytes("old destination"));
    armed = true;
    await assert.rejects(renameFusePath(fs, "/source", "/destination"), error => {
      assert.ok(error instanceof S3RenameError);
      assert.equal(error.code, "EAGAIN");
      assert.equal(error.phase, "copy");
      assert.deepEqual(error.copiedKeys, []);
      assert.deepEqual(error.deletedKeys, []);
      return true;
    });
    assert.deepEqual(await readFuseFile(fs, "/source"), bytes("source"));
    assert.deepEqual(await readFuseFile(fs, "/destination"), bytes("concurrent winner"));
  });
}

test("metadata replacement rejects a concurrent content update and never rewrites new bytes", async () => {
  let armed = false;
  const client = new MockS3Client({ buckets: ["bucket"], async authorize(request) {
    if (armed && request.operation === "putObject") {
      armed = false;
      await client.putObject({ Bucket: "bucket", Key: "input", Body: bytes("winner"), Metadata: { owner: "new" } });
    }
  } });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  await writeFuseFile(fs, "/input", bytes("original"));
  armed = true;
  await assert.rejects(setattrFusePath(fs, "/input", { atimeNs: 1000000n, mtimeNs: 2000000n }), errno("EAGAIN"));
  assert.deepEqual(await readFuseFile(fs, "/input"), bytes("winner"));
  assert.deepEqual((await client.headObject({ Bucket: "bucket", Key: "input" })).Metadata, { owner: "new" });
});

test("truncate guards the exact bytes read against a concurrent replacement", async () => {
  let armed = false;
  const client = new MockS3Client({ buckets: ["bucket"], async authorize(request) {
    if (armed && request.operation === "putObject") {
      armed = false;
      await client.putObject({ Bucket: "bucket", Key: "input", Body: bytes("winner") });
    }
  } });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  await writeFuseFile(fs, "/input", bytes("original"));
  armed = true;
  await assert.rejects(setattrFusePath(fs, "/input", { size: 2n }), errno("EAGAIN"));
  assert.deepEqual(await readFuseFile(fs, "/input"), bytes("winner"));
});

test("truncate respects the read budget and truncates to zero without GET", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket", maxReadBytes: 2 });
  await client.putObject({ Bucket: "bucket", Key: "input", Body: bytes("0123456789") });
  await assert.rejects(setattrFusePath(fs, "/input", { size: 2n }), errno("EFBIG"));
  assert.deepEqual((await client.getObject({ Bucket: "bucket", Key: "input" })).Body, bytes("0123456789"));
  const start = client.requests.length;
  await setattrFusePath(fs, "/input", { size: 0n });
  assert.equal(client.requests.slice(start).some(request => request.operation === "getObject"), false);
  assert.deepEqual(await readFuseFile(fs, "/input"), new Uint8Array());
  await writeFuseFile(fs, "/small", bytes("01"));
  await setattrFusePath(fs, "/small", { size: 1n });
  assert.deepEqual(await readFuseFile(fs, "/small"), bytes("0"));
});

test("file, directory, implicit directory and prefixed-root timestamps survive adapter reconstruction", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket", prefix: "scope" });
  await mkdirFusePath(fs, "/explicit");
  await client.putObject({ Bucket: "bucket", Key: "scope/implicit/child", Body: bytes("child") });
  await writeFuseFile(fs, "/file", bytes("original"));
  for (const path of ["/file", "/explicit", "/implicit", "/"]) await setattrFusePath(fs, path, { atimeNs: -123500000n, mtimeNs: 456250000n });
  const reopened = createS3FuseFileSystem({ transport: client, bucket: "bucket", prefix: "scope" });
  for (const path of ["/file", "/explicit", "/implicit", "/"]) {
    const stat = await statFusePath(reopened, path);
    assert.equal(stat.atimeNs, -123500000n, path);
    assert.equal(stat.mtimeNs, 456250000n, path);
  }
  assert.deepEqual(await readFuseFile(reopened, "/file"), bytes("original"));
});

test("conditional-PUT-only transports provide bounded timestamp updates without pretending server-side copy", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const fs = createS3FuseFileSystem({ transport: createS3Transport(client, { conditionalPut: true }), bucket: "bucket", maxReadBytes: 4 });
  await writeFuseFile(fs, "/input", bytes("abcd"));
  await setattrFusePath(fs, "/input", { atimeNs: 12000000n, mtimeNs: 34000000n });
  assert.equal((await statFusePath(fs, "/input")).mtimeNs, 34000000n);
  assert.deepEqual(await readFuseFile(fs, "/input"), bytes("abcd"));
  await mkdirFusePath(fs, "/directory");
  await setattrFusePath(fs, "/directory", { atimeNs: 56000000n, mtimeNs: 78000000n });
  assert.equal((await statFusePath(fs, "/directory")).mtimeNs, 78000000n);
  assert.equal(client.requests.some(request => request.operation === "copyObject"), false);
  await client.putObject({ Bucket: "bucket", Key: "large", Body: bytes("abcde") });
  await assert.rejects(setattrFusePath(fs, "/large", { atimeNs: 1000000n, mtimeNs: 2000000n }), errno("EFBIG"));
});

test("append, truncate and stream replacement preserve mode and custom metadata, not stale mtime", async () => {
  const client = new MockS3Client({ buckets: ["bucket"], now: () => new Date(1000) });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  await client.putObject({ Bucket: "bucket", Key: "input", Body: bytes("abc"), Metadata: {
    custom: "retained", "virtual-bash-mode": String(0o600), "virtual-bash-mtime": "1", "virtual-bash-atime": "2",
  } });
  await writeFuseFile(fs, "/input", bytes("d"), { flag: "a" });
  await setattrFusePath(fs, "/input", { size: 3n });
  await writeFuseFile(fs, "/input", toByteSource(bytes("new")), { mode: 0o644 });
  const stat = await statFusePath(fs, "/input");
  assert.equal(stat.mode! & 0o7777, 0o600);
  assert.equal(stat.mtimeNs, 1000000000n);
  assert.equal(stat.atimeNs, 2000000n);
  assert.equal((await client.headObject({ Bucket: "bucket", Key: "input" })).Metadata?.custom, "retained");
  assert.deepEqual(await readFuseFile(fs, "/input"), bytes("new"));
});

test("access distinguishes missing paths, virtual traversal, readonly policy and actual service denial", async () => {
  let deny = false;
  const client = new MockS3Client({ buckets: ["bucket"], authorize(request) {
    if (deny && request.operation === "headObject") throw new S3ServiceError("AccessDenied", 403);
  } });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  const readonly = createS3FuseFileSystem({ transport: client, bucket: "bucket", readOnly: true });
  await writeFuseFile(fs, "/file", bytes("data"));
  await mkdirFusePath(fs, "/directory");
  await accessFusePath(fs, "/directory", 7);
  await accessFusePath(fs, "/file", 6);
  assert.equal((await statFusePath(fs, "/file")).permissions, false);
  await assert.rejects(accessFusePath(fs, "/file", 1), errno("EACCES"));
  await assert.rejects(accessFusePath(readonly, "/file", 2), errno("EROFS"));
  await assert.rejects(accessFusePath(readonly, "/missing", 2), errno("ENOENT"));
  deny = true;
  await assert.rejects(accessFusePath(fs, "/missing", 0), errno("EACCES"));
});

test("metadata and truncate failures preserve filesystem error fidelity", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket", maxReadBytes: 4 });
  await mkdirFusePath(fs, "/directory");
  await writeFuseFile(fs, "/file", bytes("data"));
  await assert.rejects(setattrFusePath(fs, "/missing", { atimeNs: 1000000n, mtimeNs: 2000000n }), errno("ENOENT"));
  await assert.rejects(setattrFusePath(fs, "/file/", { atimeNs: 1000000n, mtimeNs: 2000000n }), errno("ENOTDIR"));
  await assert.rejects(setattrFusePath(fs, "/file", { atimeNs: NaN as unknown as bigint, mtimeNs: 0n }), errno("EINVAL"));
  await assert.rejects(setattrFusePath(fs, "/missing", { size: 0n }), errno("ENOENT"));
  await assert.rejects(setattrFusePath(fs, "/file/", { size: 0n }), errno("ENOTDIR"));
  await assert.rejects(setattrFusePath(fs, "/directory", { size: 0n }), errno("EISDIR"));
  await assert.rejects(setattrFusePath(fs, "/file", { size: -1n }), errno("EINVAL"));
  await assert.rejects(setattrFusePath(fs, "/file", { size: 5n }), errno("EFBIG"));
  assert.deepEqual(await readFuseFile(fs, "/file"), bytes("data"));
});

test("readonly and pre-aborted timestamp/truncate mutations dispatch no writes", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  const readonly = createS3FuseFileSystem({ transport: client, bucket: "bucket", readOnly: true });
  await client.putObject({ Bucket: "bucket", Key: "file", Body: bytes("retained") });
  const start = client.requests.length;
  const signal = AbortSignal.abort();
  await assert.rejects(setattrFusePath(fs, "/file", { atimeNs: 1000000n, mtimeNs: 2000000n }, { signal }), error => error === signal.reason);
  await assert.rejects(setattrFusePath(fs, "/file", { size: 0n }, { signal }), error => error === signal.reason);
  await assert.rejects(setattrFusePath(readonly, "/file", { atimeNs: 1000000n, mtimeNs: 2000000n }), errno("EROFS"));
  await assert.rejects(setattrFusePath(readonly, "/file", { size: 0n }), errno("EROFS"));
  assert.equal(client.requests.slice(start).some(request => ["getObject", "putObject", "copyObject", "deleteObject"].includes(request.operation)), false);
});

test("buffered mock snapshots input bytes and metadata before asynchronous authorization", async () => {
  let released!: () => void;
  const gate = new Promise<void>(resolve => { released = resolve; });
  const client = new MockS3Client({ buckets: ["bucket"], authorize: () => gate });
  const payload = bytes("original");
  const metadata = { custom: "original" };
  const writing = client.putObject({ Bucket: "bucket", Key: "input", Body: payload, Metadata: metadata });
  payload.fill(255);
  metadata.custom = "changed";
  released();
  await writing;
  const output = await client.getObject({ Bucket: "bucket", Key: "input" });
  assert.deepEqual(output.Body, bytes("original"));
  assert.deepEqual(output.Metadata, { custom: "original" });
});

test("mock enforces the provider metadata budget without altering the object", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket" });
  await client.putObject({ Bucket: "bucket", Key: "input", Body: bytes("data"), Metadata: { custom: "x".repeat(2040) } });
  await assert.rejects(setattrFusePath(fs, "/input", { atimeNs: 1000000n, mtimeNs: 2000000n }), errno("EINVAL"));
  assert.deepEqual(await readFuseFile(fs, "/input"), bytes("data"));
});

test("metadata-only changes can share an ETag: copy conditions do not claim a distributed metadata lock", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const first = await client.putObject({ Bucket: "bucket", Key: "input", Body: bytes("data"), Metadata: { custom: "first" } });
  const second = await client.putObject({ Bucket: "bucket", Key: "input", Body: bytes("data"), Metadata: { custom: "second" } });
  assert.equal(first.ETag, second.ETag);
  await client.copyObject({ Bucket: "bucket", Key: "input", CopySource: "bucket/input", CopySourceIfMatch: first.ETag,
    IfMatch: first.ETag, MetadataDirective: "REPLACE", Metadata: { custom: "last writer" } });
  assert.equal((await client.headObject({ Bucket: "bucket", Key: "input" })).Metadata?.custom, "last writer");
});
