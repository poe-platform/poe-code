import { mkdirFusePath, readFuseDirectory, readFuseFile, readFuseFileStream, removeFusePath, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { MockS3Client, createS3FuseFileSystem, S3RenameError, S3ServiceError, createS3Transport } from "../../../src/fs/s3/index.js";
import type { MockS3Operation, S3ListOutput } from "../../../src/fs/s3/index.js";
import { binary, deferred, errno } from "../../fs/conformance/fixtures.js";

const bucket = "independent-stress";

test("s3: 1203 files paginate without omissions across a subtree rename and recursive delete", async () => {
  const mock = new MockS3Client({ buckets: [bucket], pageSize: 19 });
  const fs = createS3FuseFileSystem({ transport: mock, bucket, prefix: "scope", pageSize: 23, allowNonAtomicRename: true,
    removalLimits: { maxRequests: 1500, maxListEntries: 1500, maxDeleteObjects: 1500 } });
  await mkdirFusePath(fs, "/tree");
  const names = Array.from({ length: 1203 }, (_, index) => `file-${String(index).padStart(4, "0")}`);
  for (const name of names) await mock.putObject({ Bucket: bucket, Key: `scope/tree/${name}`, Body: binary.slice(0, 3) });
  await mock.putObject({ Bucket: bucket, Key: "scope/tree-sibling", Body: binary });
  assert.deepEqual((await readFuseDirectory(fs, "/tree")).map((entry) => new TextDecoder().decode(entry.name)).sort(), names);
  assert.ok(mock.requests.filter((request) => request.operation === "listObjectsV2" && "ContinuationToken" in request.input).length >= 63);
  await renameFusePath(fs, "/tree", "/moved");
  assert.deepEqual((await readFuseDirectory(fs, "/moved")).map((entry) => new TextDecoder().decode(entry.name)).sort(), names);
  assert.deepEqual(await readFuseFile(fs, "/moved/file-1202"), binary.slice(0, 3));
  await assert.rejects(statFusePath(fs, "/tree"), errno("ENOENT"));
  await removeFusePath(fs, "/moved", { recursive: true });
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(({ name, type }) => ({ name: new TextDecoder().decode(name), type })), [{ name: "tree-sibling", type: "file" }]);
  assert.deepEqual(await readFuseFile(fs, "/tree-sibling"), binary);
});

for (const [name, page] of Object.entries({
  "out-of-prefix key": { Contents: [{ Key: "elsewhere/leak", Size: 1 }], IsTruncated: false },
  "missing continuation token": { Contents: [], IsTruncated: true },
  "cyclic continuation token": { Contents: [], IsTruncated: true, NextContinuationToken: "same" },
  "invalid object size": { Contents: [{ Key: "scope/file", Size: -1 }], IsTruncated: false },
  "nested non-direct child": { Contents: [{ Key: "scope/nested/file", Size: 1 }], IsTruncated: false },
} satisfies Record<string, S3ListOutput>)) {
  test(`s3: malformed listing ${name} fails closed`, async () => {
    const mock = new MockS3Client({ buckets: [bucket] });
    const transport = createS3Transport(mock, mock.capabilities);
    let calls = 0;
    transport.listObjectsV2 = async (input) => {
      if (input.Delimiter === undefined) return { Contents: [], IsTruncated: false };
      calls++;
      assert.ok(calls <= 3, "pagination must terminate");
      return page;
    };
    const fs = createS3FuseFileSystem({ transport, bucket, prefix: "scope" });
    const directory = await fs.opendir(fs.root);
    try { await assert.rejects(fs.readdir(fs.root, directory, 0n, 128), errno("EIO")); }
    finally { await fs.releasedir(fs.root, directory); }
    assert.equal(calls, name === "cyclic continuation token" ? 2 : 1, "adapter must reject before the transport guard can mask a pagination loop");
    assert.equal(mock.requests.length, 0);
  });
}

test("s3: maxListEntries rejects rather than returning a truncated listing", async () => {
  const mock = new MockS3Client({ buckets: [bucket], pageSize: 2 });
  for (let index = 0; index < 6; index++) await mock.putObject({ Bucket: bucket, Key: `scope/file-${index}`, Body: binary });
  const fs = createS3FuseFileSystem({ transport: mock, bucket, prefix: "scope", maxListEntries: 5 });
  await assert.rejects(readFuseDirectory(fs, "/"), errno("EFBIG"));
});

test("s3: exclusive copy rejects a destination created during copy authorization", async () => {
  const competing = new Uint8Array([255, 0, 73]);
  let raced = false;
  const mock = new MockS3Client({ buckets: [bucket], authorize: async (request) => {
    if (request.operation === "putObject" && "Key" in request.input && request.input.Key === "dest" && !raced) {
      raced = true;
      await mock.putObject({ Bucket: bucket, Key: "dest", Body: competing });
    }
  } });
  const fs = createS3FuseFileSystem({ transport: mock, bucket });
  await writeFuseFile(fs, "/source", binary);
  await assert.rejects(writeFuseFile(fs, "/dest", readFuseFileStream(fs, "/source"), { flag: "wx" }), errno("EEXIST"));
  assert.equal(raced, true);
  assert.deepEqual(await readFuseFile(fs, "/source"), binary);
  assert.deepEqual(await readFuseFile(fs, "/dest"), competing);
});

for (const operation of ["getObject", "putObject", "listObjectsV2"] satisfies MockS3Operation[]) {
  test(`s3: cancellation during ${operation} reaches the repository mock`, { timeout: 3000 }, async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    let active = false;
    const mock = new MockS3Client({ buckets: [bucket], authorize: async (request) => {
      if (active && request.operation === operation) { entered.resolve(); await release.promise; }
    } });
    const fs = createS3FuseFileSystem({ transport: mock, bucket, prefix: "scope" });
    await writeFuseFile(fs, "/file", binary);
    const controller = new AbortController();
    active = true;
    const pending = operation === "getObject" ? readFuseFile(fs, "/file", { signal: controller.signal })
      : operation === "putObject" ? writeFuseFile(fs, "/file", new Uint8Array([9]), { signal: controller.signal })
        : readFuseDirectory(fs, "/", { signal: controller.signal });
    const rejected = assert.rejects(pending, error => error === controller.signal.reason);
    try {
      await entered.promise;
      controller.abort();
    } finally { release.resolve(); }
    await rejected;
    active = false;
    assert.deepEqual(await readFuseFile(fs, "/file"), binary);
  });
}

test("s3: explicit non-atomic rename opt-out rejects before host effects", async (context) => {
  const mock = new MockS3Client({ buckets: [bucket] });
  const fs = createS3FuseFileSystem({ transport: mock, bucket, allowNonAtomicRename: false });
  await writeFuseFile(fs, "/source", binary);
  const count = mock.requests.length;
  await assert.rejects(fs.rename!(fs.root, new TextEncoder().encode("source"), fs.root, new TextEncoder().encode("dest")), errno("ENOTSUP"));
  assert.equal(mock.requests.length, count);
  assert.deepEqual(await readFuseFile(fs, "/source"), binary);
  await assert.rejects(statFusePath(fs, "/dest"), errno("ENOENT"));

  context.diagnostic("PROFILE: explicit opt-out rejects; default guarded rename remains non-atomic copy/delete");
});

for (const failurePhase of ["copy", "delete"] as const) {
  test(`s3: non-atomic rename reports exact ${failurePhase}-phase partial state`, async () => {
    let enabled = false;
    let attempts = 0;
    const mock = new MockS3Client({ buckets: [bucket], authorize: (request) => {
      if (enabled && request.operation === (failurePhase === "copy" ? "copyObject" : "deleteObject") && ++attempts === 2) {
        throw new S3ServiceError("AccessDenied", 403);
      }
    } });
    const fs = createS3FuseFileSystem({ transport: mock, bucket, allowNonAtomicRename: true });
    await mkdirFusePath(fs, "/source");
    await writeFuseFile(fs, "/source/one", binary);
    await writeFuseFile(fs, "/source/two", binary);
    enabled = true;
    let failure!: S3RenameError;
    await assert.rejects(renameFusePath(fs, "/source", "/dest"), (error: unknown) => {
      assert.ok(error instanceof S3RenameError);
      assert.equal(error.phase, failurePhase);
      assert.equal(error.code, "EACCES");
      assert.equal(error.path, "/source");
      assert.equal(error.dest, "/dest");
      failure = error;
      return true;
    });
    enabled = false;
    assert.deepEqual(failure.copiedKeys, failurePhase === "copy" ? ["dest/"] : ["dest/", "dest/one", "dest/two"]);
    assert.deepEqual(failure.deletedKeys, failurePhase === "copy" ? [] : ["source/"]);
    const keys = (await mock.listObjectsV2({ Bucket: bucket })).Contents!.map(entry => entry.Key!);
    assert.deepEqual(keys, failurePhase === "copy"
      ? ["dest/", "source/", "source/one", "source/two"]
      : ["dest/", "dest/one", "dest/two", "source/one", "source/two"]);
    for (const key of keys) {
      assert.deepEqual((await mock.getObject({ Bucket: bucket, Key: key })).Body, key.endsWith("/") ? new Uint8Array() : binary);
    }
    assert.deepEqual(await readFuseFile(fs, "/source/one"), binary);
    assert.deepEqual(await readFuseFile(fs, "/source/two"), binary);
  });
}

test("s3: unrepresentable object keys and file-prefix collisions remain explicit", async () => {
  for (const key of ["scope/../escape", "scope/double//child", "scope/dot/./child"]) {
    const mock = new MockS3Client({ buckets: [bucket] });
    await mock.putObject({ Bucket: bucket, Key: key, Body: binary });
    const fs = createS3FuseFileSystem({ transport: mock, bucket, prefix: "scope" });
    await assert.rejects(removeFusePath(fs, "/", { recursive: true }), errno("EBUSY"));
    await assert.rejects(readFuseDirectory(fs, key.includes("double") ? "/double" : key.includes("dot") ? "/dot" : "/"), errno("ENOTSUP"));
    assert.equal((await mock.headObject({ Bucket: bucket, Key: key })).ContentLength, binary.length);
  }
  const mock = new MockS3Client({ buckets: [bucket] });
  await mock.putObject({ Bucket: bucket, Key: "scope/file", Body: binary });
  await mock.putObject({ Bucket: bucket, Key: "scope/file/child", Body: binary });
  await assert.rejects(readFuseDirectory(createS3FuseFileSystem({ transport: mock, bucket, prefix: "scope" }), "/"), errno("ENOTSUP"));
});

for (const flag of ["a", "wx"] as const) {
  test(`s3: concurrent ${flag} writes enforce transport preconditions without lost updates`, { timeout: 3000 }, async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    let active = false;
    let arrivals = 0;
    const mock = new MockS3Client({ buckets: [bucket], authorize: async (request) => {
      if (active && request.operation === "putObject") {
        if (++arrivals === 2) entered.resolve();
        await release.promise;
      }
    } });
    const fs = createS3FuseFileSystem({ transport: mock, bucket });
    if (flag === "a") await writeFuseFile(fs, "/file", binary);
    active = true;
    const results = Promise.allSettled([
      writeFuseFile(fs, "/file", new Uint8Array([17]), { flag }),
      writeFuseFile(fs, "/file", new Uint8Array([18]), { flag }),
    ]);
    try { await entered.promise; }
    finally { release.resolve(); }
    const settled = await results;
    active = false;
    assert.equal(settled.filter((result) => result.status === "fulfilled").length, 1);
    const rejected = settled.find((result) => result.status === "rejected");
    assert.ok(rejected && rejected.status === "rejected");
    errno(flag === "a" ? "EAGAIN" : "EEXIST")(rejected.reason);
    const winner = settled.findIndex((result) => result.status === "fulfilled");
    const actual = await readFuseFile(fs, "/file");
    assert.deepEqual(actual, flag === "a" ? new Uint8Array([...binary, 17 + winner]) : new Uint8Array([17 + winner]));
  });
}

test("s3: read-only capability rejects every mutating required operation", async () => {
  const mock = new MockS3Client({ buckets: [bucket] });
  await mock.putObject({ Bucket: bucket, Key: "file", Body: binary });
  const fs = createS3FuseFileSystem({ transport: mock, bucket, readOnly: true, allowNonAtomicRename: true });
  const entry = await fs.lookup(fs.root, new TextEncoder().encode("file"));
  const before = mock.requests.length;
  for (const operation of [
    () => fs.create!(fs.root, new TextEncoder().encode("file"), { flag: "w" }),
    () => fs.open(entry.ino, { access: "write", writeOperation: "append" }),
    () => fs.mkdir!(fs.root, new TextEncoder().encode("dir"), undefined),
    () => fs.unlink!(fs.root, new TextEncoder().encode("file")),
    () => fs.rename!(fs.root, new TextEncoder().encode("file"), fs.root, new TextEncoder().encode("dest")),
    () => fs.publish!(fs.root, new TextEncoder().encode("copy"), readFuseFileStream(fs, "/file"), { expected: null }),
  ]) await assert.rejects(operation(), errno("EROFS"));
  assert.equal(mock.requests.length, before);
  await fs.forget(entry.ino, 1);
  await assert.rejects(fs.access(fs.root, 2), errno("EROFS"));
  assert.deepEqual(await readFuseFile(fs, "/file"), binary);
});

for (const streamingRead of [true, false]) test(`s3: false body lengths reject exact-byte corruption streaming=${streamingRead}`, async () => {
  const mock = new MockS3Client({ buckets: [bucket] });
  await mock.putObject({ Bucket: bucket, Key: "file", Body: binary });
  const transport = createS3Transport(mock, { ...mock.capabilities, streamingRead });
  let reads = 0;
  transport.getObjectStream = async (input, options) => {
    reads++;
    return { ...await mock.getObjectStream(input, options), ContentLength: binary.length + 1 };
  };
  transport.getObject = async (input, options) => {
    reads++;
    return { ...await mock.getObject(input, options), ContentLength: binary.length + 1 };
  };
  const fs = createS3FuseFileSystem({ transport, bucket });
  await assert.rejects(readFuseFile(fs, "/file"), errno("EIO"));
  assert.equal(reads, 1);
});
