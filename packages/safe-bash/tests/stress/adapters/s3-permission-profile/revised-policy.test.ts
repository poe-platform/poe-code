import { accessFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, resolveFusePath, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { FsError } from "../../../../src/contracts/errors.js";
import { MockS3Client, createS3FuseFileSystem, S3ServiceError } from "../../../../src/fs/s3/index.js";
import type { MockS3Operation } from "../../../../src/fs/s3/index.js";

const bytes = new Uint8Array([0, 255, 17, 128]);
const replacement = new Uint8Array([33, 0]);
const errno = (code: string, path?: string) => (error: unknown) => {
  assert.ok(error instanceof FsError);
  assert.equal(error.code, code);
  if (path !== undefined) assert.equal(error.path, path);
  return true;
};
function fixture() {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const options = { bucket: "bucket", prefix: "profile", transport: client };
  return { client, fs: createS3FuseFileSystem(options), fresh: createS3FuseFileSystem(options) };
}

for (const mode of [0, 0o600, 0o755]) test(`approved advisory mode ${mode.toString(8)} is not privacy or execute authorization`, async () => {
  const { client, fs, fresh } = fixture();
  assert.equal((await fs.getattr(fs.root)).permissions, false);
  await writeFuseFile(fs, "/file", bytes, { mode, flag: "wx" });
  assert.deepEqual(client.requests.map(({ operation, input }) => [
    operation, "Key" in input ? input.Key : "Prefix" in input ? input.Prefix : undefined,
  ]), [
    ["headObject", "profile/"],
    ["headObject", "profile/"],
    ["headObject", "profile/file"],
    ["headObject", "profile/file/"],
    ["listObjectsV2", "profile/file/"],
    ["headObject", "profile/file"],
    ["headObject", "profile/file/"],
    ["listObjectsV2", "profile/file/"],
    ["putObject", "profile/file"],
    ["putObject", "profile/file"],
  ]);
  const writes = client.requests.filter(request => request.operation === "putObject");
  assert.equal(writes.length, 2);
  const [creation, publication] = writes;
  assert.ok(creation && "IfNoneMatch" in creation.input && "Body" in creation.input);
  assert.equal(creation.input.IfNoneMatch, "*");
  assert.deepEqual(creation.input.Body, new Uint8Array());
  assert.ok(publication && "IfMatch" in publication.input && "Body" in publication.input);
  assert.equal(typeof publication.input.IfMatch, "string");
  assert.deepEqual(publication.input.Body, bytes);
  assert.equal((await statFusePath(fresh, "/file")).mode! & 0o7777, mode);
  assert.deepEqual(await readFuseFile(fresh, "/file", { maxBytes: 32 }), bytes);
  const raw = await client.getObject({ Bucket: "bucket", Key: "profile/file" });
  assert.deepEqual(raw.Body, bytes);
  assert.equal(raw.Metadata?.["virtual-bash-mode"], String(mode));
  for (const access of [0, 2, 4, 6]) await accessFusePath(fs, "/file", access);
  for (const access of [1, 3, 5, 7]) await assert.rejects(accessFusePath(fs, "/file", access), errno("EACCES"));
  await writeFuseFile(fs, "/file", replacement, { mode: 0o777 });
  assert.equal((await statFusePath(fresh, "/file")).mode! & 0o7777, mode);
  assert.deepEqual(await readFuseFile(fresh, "/file", { maxBytes: 32 }), replacement);
});

test("approved mode0000 directory permits traversal and exact child namespace", async () => {
  const { fs, fresh } = fixture();
  await mkdirFusePath(fs, "/dir", { mode: 0 });
  assert.equal((await statFusePath(fresh, "/dir")).mode! & 0o7777, 0);
  assert.deepEqual(await readFuseDirectory(fresh, "/dir"), []);
  for (const access of [0, 1, 2, 3, 4, 5, 6, 7]) await accessFusePath(fresh, "/dir", access);
  await writeFuseFile(fresh, "/dir/child", bytes);
  assert.deepEqual((await readFuseDirectory(fs, "/dir")).map(({ name, type }) => ({ name: new TextDecoder().decode(name), type })), [{ name: "child", type: "file" }]);
  assert.deepEqual(await readFuseFile(fs, "/dir/child", { maxBytes: 32 }), bytes);
});

test("chmod and invalid modes reject before requests; exclusivity preserves exact bytes", async () => {
  const { client, fs } = fixture();
  await writeFuseFile(fs, "/file", bytes, { mode: 0o600 });
  const entry = await resolveFusePath(fs, "/file");
  const beforeMode = client.requests.length;
  await assert.rejects(fs.setattr!(entry.ino, { mode: 0 }), errno("ENOTSUP"));
  assert.equal(client.requests.length, beforeMode);
  await assert.rejects(setattrFusePath(fs, "/missing", { mode: 0 }), errno("ENOENT", "/missing"));
  for (const mode of [-1, 0o10000, NaN, 0.5]) {
    const start = client.requests.length;
    await assert.rejects(fs.create!(fs.root, new TextEncoder().encode("invalid"), { flag: "w", mode }), errno("EINVAL"));
    await assert.rejects(fs.mkdir!(fs.root, new TextEncoder().encode("invalid-dir"), mode), errno("EINVAL"));
    assert.equal(client.requests.length, start);
  }
  for (const flag of ["wx", "ax"] as const) {
    const start = client.requests.length;
    await assert.rejects(writeFuseFile(fs, "/file", replacement, { flag, mode: 0 }), errno("EEXIST", "/file"));
    assert.ok(client.requests.slice(start).every(request => request.operation !== "putObject"));
    assert.deepEqual(await readFuseFile(fs, "/file", { maxBytes: 32 }), bytes);
  }
  for (const mode of [-1, 8, NaN, 1.5]) {
    const start = client.requests.length;
    await assert.rejects(fs.access(entry.ino, mode), errno("EINVAL"));
    assert.equal(client.requests.length, start);
  }
  await entry.forget();
  for (const mode of [0, 1, 2, 4]) await assert.rejects(accessFusePath(fs, "/missing", mode), errno("ENOENT", "/missing"));
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(({ name, type }) => ({ name: new TextDecoder().decode(name), type })), [{ name: "file", type: "file" }]);
});

test("readonly policy and provider denials remain errors, access is not GET/PUT authorization", async () => {
  let denied: MockS3Operation | undefined;
  const client = new MockS3Client({ buckets: ["bucket"], authorize(request) {
    if (request.operation === denied) throw new S3ServiceError("AccessDenied", 403);
  } });
  const fs = createS3FuseFileSystem({ bucket: "bucket", transport: client });
  const readonly = createS3FuseFileSystem({ bucket: "bucket", transport: client, readOnly: true });
  await writeFuseFile(fs, "/file", bytes, { mode: 0 });
  const start = client.requests.length;
  await assert.rejects(readonly.create!(readonly.root, new TextEncoder().encode("file"), { flag: "w", mode: 0o600 }), errno("EROFS"));
  assert.equal(client.requests.length, start);
  await assert.rejects(accessFusePath(readonly, "/file", 2), errno("EROFS"));
  await accessFusePath(readonly, "/file", 4);
  denied = "getObject";
  await accessFusePath(fs, "/file", 4);
  await assert.rejects(readFuseFile(fs, "/file", { maxBytes: 32 }), errno("EACCES"));
  denied = "putObject";
  await accessFusePath(fs, "/file", 2);
  await assert.rejects(writeFuseFile(fs, "/file", replacement), errno("EACCES"));
  denied = "headObject";
  await assert.rejects(accessFusePath(fs, "/file", 4), errno("EACCES"));
  denied = undefined;
  assert.deepEqual(await readFuseFile(fs, "/file", { maxBytes: 32 }), bytes);
});

test("pre-aborted supported operations preserve cancellation without requests or mutation", async () => {
  const { client, fs } = fixture();
  await writeFuseFile(fs, "/file", bytes, { mode: 0 });
  for (const reason of [new Error("abort"), new FsError("ENOENT"), new FsError("EACCES")]) {
    const signal = AbortSignal.abort(reason);
    const start = client.requests.length;
    for (const mode of [0, 1, 2, 4]) await assert.rejects(accessFusePath(fs, "/file", mode, { signal }), error => error === reason);
    await assert.rejects(writeFuseFile(fs, "/file", replacement, { mode: 0o600, signal }), error => error === reason);
    await assert.rejects(mkdirFusePath(fs, "/cancelled", { mode: 0, signal }), error => error === reason);
    assert.equal(client.requests.length, start);
  }
  assert.deepEqual(await readFuseFile(fs, "/file", { maxBytes: 32 }), bytes);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(({ name, type }) => ({ name: new TextDecoder().decode(name), type })), [{ name: "file", type: "file" }]);
});
