import { rmdirFusePath, realpathFusePath, accessFusePath, linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readFuseFileStream, readlinkFusePath, removeFusePath, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { runCopy } from "../mount/identity-authority-review/implementation/support.js";
import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { isFsError } from "../../../src/contracts/errors.js";
import type { ErrnoCode } from "../../../src/contracts/errors.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import {
  createS3Transport, MockS3Client, createS3FuseFileSystem, S3RenameError, S3ServiceError,
} from "../../../src/fs/s3/index.js";
import type {
  MockS3ClientOptions, S3FuseOptions, S3PutInput, S3Transport,
} from "../../../src/fs/s3/index.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const text = (data: Uint8Array): string => new TextDecoder().decode(data);
const errno = (code: ErrnoCode) => (error: unknown): boolean => isFsError(error, code);

function fixture(options: Partial<S3FuseOptions> = {}, mockOptions: Partial<MockS3ClientOptions> = {}) {
  const client = new MockS3Client({ buckets: ["bucket"], ...mockOptions });
  const fs = createS3FuseFileSystem({ bucket: "bucket", prefix: "mount", transport: client, ...options });
  return { client, fs };
}

async function seed(client: MockS3Client, key: string, value = ""): Promise<void> {
  await client.putObject({ Bucket: "bucket", Key: key, Body: bytes(value) });
}

test("S3 adapter conforms to FuseFileSystem and construction is offline with explicit transport", async () => {
  const { client, fs } = fixture();
  const contract: FuseFileSystem = fs;
  assert.equal(client.requests.length, 0);
  assert.equal((await contract.getattr(contract.root)).permissions, false);
  assert.throws(() => createS3FuseFileSystem({ bucket: "bucket" } as S3FuseOptions), errno("EINVAL"));
  assert.equal((await statFusePath(contract, "/")).type, "directory");
  assert.deepEqual(await readFuseDirectory(contract, "/"), []);
});

test("file operations preserve empty bytes, invalid UTF-8, NULs, and caller buffer ownership", async () => {
  const { fs } = fixture();
  await writeFuseFile(fs, "/empty", new Uint8Array());
  assert.deepEqual(await readFuseFile(fs, "/empty", { maxBytes: 0 }), new Uint8Array());
  const original = new Uint8Array([0, 255, 254, 128, 13, 10]);
  const writing = writeFuseFile(fs, "/binary", original);
  original.fill(1);
  await writing;
  const first = await readFuseFile(fs, "/binary");
  assert.deepEqual(first, new Uint8Array([0, 255, 254, 128, 13, 10]));
  first.fill(2);
  assert.deepEqual(await readFuseFile(fs, "/binary"), new Uint8Array([0, 255, 254, 128, 13, 10]));
  assert.equal((await statFusePath(fs, "/binary")).size, 6n);
  await writeFuseFile(fs, "/binary", bytes("replacement"));
  assert.equal(text(await readFuseFile(fs, "/binary")), "replacement");
});

test("explicit and implicit directories project object prefixes without leaking neighboring prefixes", async () => {
  const { client, fs } = fixture({}, { pageSize: 1 });
  await seed(client, "mount/implicit/nested/file", "content");
  await seed(client, "mount-other/secret", "never visible");
  await mkdirFusePath(fs, "/empty");
  await mkdirFusePath(fs, "/parent/child", { recursive: true });
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => ({ name: text(entry.name), type: entry.type })), [
    { name: "empty", type: "directory" }, { name: "implicit", type: "directory" }, { name: "parent", type: "directory" },
  ]);
  assert.equal((await statFusePath(fs, "/implicit")).type, "directory");
  assert.equal(text(await readFuseFile(fs, "/implicit/nested/file")), "content");
  assert.equal((await client.headObject({ Bucket: "bucket", Key: "mount/empty/" })).ContentLength, 0);
  assert.deepEqual(await readFuseDirectory(fs, "/empty"), []);
});

test("mkdir, file parents, missing paths, suffixes, and nonempty removal report contract errors", async () => {
  const { fs } = fixture();
  await assert.rejects(readFuseFile(fs, "/missing"), errno("ENOENT"));
  await assert.rejects(mkdirFusePath(fs, "/missing/child"), errno("ENOENT"));
  await assert.rejects(writeFuseFile(fs, "/missing/child", bytes("value")), errno("ENOENT"));
  await writeFuseFile(fs, "/file", bytes("value"));
  await assert.rejects(writeFuseFile(fs, "/file/child", bytes("value")), errno("ENOTDIR"));
  await assert.rejects(statFusePath(fs, "/file/"), errno("ENOTDIR"));
  await assert.rejects(readFuseDirectory(fs, "/file"), errno("ENOTDIR"));
  await assert.rejects(mkdirFusePath(fs, "/file"), errno("EEXIST"));
  await mkdirFusePath(fs, "/dir");
  await assert.rejects(mkdirFusePath(fs, "/dir"), errno("EEXIST"));
  await mkdirFusePath(fs, "/dir", { recursive: true });
  await assert.rejects(readFuseFile(fs, "/dir"), errno("EISDIR"));
  await assert.rejects(writeFuseFile(fs, "/dir", bytes("value")), errno("EISDIR"));
  await writeFuseFile(fs, "/dir/file", bytes("value"));
  await assert.rejects(rmdirFusePath(fs, "/dir"), errno("ENOTEMPTY"));
  await assert.rejects(removeFusePath(fs, "/", { recursive: true }), errno("EBUSY"));
  await removeFusePath(fs, "/missing", { force: true });
  await removeFusePath(fs, "/absent/child", { force: true });
  await assert.rejects(removeFusePath(fs, "/missing"), errno("ENOENT"));
  await mkdirFusePath(fs, "/empty");
  await rmdirFusePath(fs, "/empty");
  await assert.rejects(statFusePath(fs, "/empty"), errno("ENOENT"));
});

test("parent traversal remains confined to the mounted prefix", async () => {
  const { fs, client } = fixture();
  await mkdirFusePath(fs, "/inside");
  for (const path of ["../outside", "/../../outside", "/inside/../../outside"]) {
    await writeFuseFile(fs, path, bytes("confined"));
    assert.equal(text(await readFuseFile(fs, path)), "confined");
    assert.equal(text((await client.getObject({ Bucket: "bucket", Key: "mount/outside" })).Body as Uint8Array), "confined");
    await removeFusePath(fs, path);
  }
  assert.equal(client.requests.every(request => !("Key" in request.input) || request.input.Key.startsWith("mount/")), true);
  await assert.rejects(statFusePath(fs, "/nul\0byte"), errno("EINVAL"));
  await assert.rejects(statFusePath(fs, "/unpaired\ud800"), errno("EINVAL"));
});

test("literal percent escapes, backslashes, Unicode, and spaces do not become path traversal", async () => {
  const { client, fs } = fixture();
  for (const name of ["%2e%2e", "%2F", "a\\b", "space + # ?", "😀é"]) {
    await writeFuseFile(fs, `/${name}`, bytes(name));
    assert.equal(text(await readFuseFile(fs, `/${name}`)), name);
    assert.equal(text((await client.getObject({ Bucket: "bucket", Key: `mount/${name}` })).Body as Uint8Array), name);
  }
  await mkdirFusePath(fs, "/normalized");
  await writeFuseFile(fs, "//normalized/.././name", bytes("normalized"));
  assert.equal(await realpathFusePath(fs, "./name"), "/name");
  assert.deepEqual(await statFusePath(fs, "name", { followFinal: false }), await statFusePath(fs, "/name"));
});

test("prefixes and limits validate before any requests and object key byte limits include prefix", async () => {
  const { client } = fixture();
  for (const prefix of ["/absolute", "../escape", "a/../b", "a//b", "nul\0", "\ud800"]) {
    assert.throws(() => createS3FuseFileSystem({ transport: client, bucket: "bucket", prefix }), errno("EINVAL"));
  }
  for (const options of [{ pageSize: 0 }, { pageSize: 1001 }, { maxReadBytes: -1 }, { maxListEntries: 0 }]) {
    assert.throws(() => createS3FuseFileSystem({ transport: client, bucket: "bucket", ...options }), errno("EINVAL"));
  }
  assert.equal(client.requests.length, 0);
  const { fs } = fixture();
  const parent = Array(3).fill("x".repeat(255)).join("/");
  await mkdirFusePath(fs, `/${parent}`, { recursive: true });
  const key = parent + "/" + "x".repeat(250);
  await writeFuseFile(fs, `/${key}`, bytes("fits"));
  assert.equal(text(await readFuseFile(fs, `/${key}`)), "fits");
  await assert.rejects(writeFuseFile(fs, `/${key}x`, bytes("too long")), errno("ENAMETOOLONG"));
  await assert.rejects(mkdirFusePath(fs, `/${key}`), errno("ENAMETOOLONG"));
  await assert.rejects(mkdirFusePath(fs, `/${parent}/${"y".repeat(250)}`), errno("ENAMETOOLONG"));
  assert.equal(text(await readFuseFile(fs, `/${key}`)), "fits");
});

test("readdir traverses more than 1000 objects and recursive rm snapshots every page before deleting", async () => {
  const { fs, client } = fixture({ pageSize: 137, removalLimits: { maxRequests: 1200, maxListEntries: 1200, maxDeleteObjects: 1103 } });
  for (let index = 0; index < 1103; index++) await seed(client, `mount/tree/file-${String(index).padStart(4, "0")}`, String(index));
  await seed(client, "mount/tree-other/file", "keep");
  assert.equal((await readFuseDirectory(fs, "/tree")).length, 1103);
  await removeFusePath(fs, "/tree", { recursive: true });
  await assert.rejects(statFusePath(fs, "/tree"), errno("ENOENT"));
  assert.equal(text(await readFuseFile(fs, "/tree-other/file")), "keep");
  const deletes = client.requests.filter((request) => request.operation === "deleteObject");
  assert.equal(deletes.length, 1103);
  const firstDelete = client.requests.findIndex((request) => request.operation === "deleteObject");
  assert.equal(client.requests.slice(firstDelete, firstDelete + 1103).every((request) => request.operation === "deleteObject"), true);
});

test("listing resource limits fail before recursive deletion modifies any objects", async () => {
  const { fs, client } = fixture({ maxListEntries: 2 }, { pageSize: 1 });
  for (const key of ["mount/tree/a", "mount/tree/b", "mount/tree/c"]) await seed(client, key);
  await assert.rejects(readFuseDirectory(fs, "/tree"), errno("EFBIG"));
  await assert.rejects(removeFusePath(fs, "/tree", { recursive: true }), errno("EFBIG"));
  assert.equal(client.requests.some((request) => request.operation === "deleteObject"), false);
});

for (const malformed of ["missing-token", "repeated-token", "escaped-key", "bad-size", "escaped-prefix", "invalid-truncated"] as const) {
  test(`malformed list response fails closed: ${malformed}`, async () => {
    const client = new MockS3Client({ buckets: ["bucket"] });
    const transport: S3Transport = {
      ...createS3Transport(client),
      async listObjectsV2(input) {
        if (input.MaxKeys === 1) return { Contents: [] };
        switch (malformed) {
          case "missing-token": return { IsTruncated: true };
          case "repeated-token": return { IsTruncated: true, NextContinuationToken: "same" };
          case "escaped-key": return { Contents: [{ Key: "outside/secret", Size: 0 }] };
          case "bad-size": return { Contents: [{ Key: "mount/file", Size: -1 }] };
          case "escaped-prefix": return { CommonPrefixes: [{ Prefix: "outside/" }] };
          case "invalid-truncated": return { IsTruncated: "false" as unknown as boolean };
        }
      },
    };
    const fs = createS3FuseFileSystem({ transport, bucket: "bucket", prefix: "mount" });
    await assert.rejects(readFuseDirectory(fs, "/"), errno("EIO"));
  });
}

test("zero-item truncated pages are followed rather than treated as end-of-list", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const transport: S3Transport = {
    ...createS3Transport(client),
    async listObjectsV2(input) {
      if (input.MaxKeys === 1) return {};
      return input.ContinuationToken === undefined
        ? { IsTruncated: true, NextContinuationToken: "continue" }
        : { IsTruncated: false, Contents: [{ Key: "mount/last", Size: 0 }] };
    },
  };
  const fs = createS3FuseFileSystem({ transport, bucket: "bucket", prefix: "mount" });
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => ({ name: text(entry.name), type: entry.type })), [{ name: "last", type: "file" }]);
});

test("implicit directory existence follows empty truncated pages", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  await seed(client, "mount/implicit/child", "data");
  const transport: S3Transport = {
    ...createS3Transport(client),
    async listObjectsV2(input, options) {
      if (input.Prefix === "mount/implicit/" && input.ContinuationToken === undefined) {
        return { Contents: [], IsTruncated: true, NextContinuationToken: "empty-first-page" };
      }
      if (input.ContinuationToken === "empty-first-page") {
        const { ContinuationToken: ignoredToken, ...rest } = input;
        return client.listObjectsV2(rest, options);
      }
      return client.listObjectsV2(input, options);
    },
  };
  const fs = createS3FuseFileSystem({ transport, bucket: "bucket", prefix: "mount" });
  assert.equal((await statFusePath(fs, "/implicit")).type, "directory");
  assert.equal(text(await readFuseFile(fs, "/implicit/child")), "data");
});

test("ambiguous file/prefix collisions are not silently hidden or deleted", async () => {
  const { fs, client } = fixture();
  await seed(client, "mount/collision", "file");
  await seed(client, "mount/collision/child", "child");
  await assert.rejects(statFusePath(fs, "/collision"), errno("ENOTSUP"));
  await assert.rejects(readFuseDirectory(fs, "/"), errno("ENOTSUP"));
  await assert.rejects(readFuseFile(fs, "/collision/child"), errno("ENOTSUP"));
  await assert.rejects(removeFusePath(fs, "/collision", { recursive: true }), errno("ENOTSUP"));
  assert.equal(client.requests.some((request) => request.operation === "deleteObject"), false);
});

for (const key of ["mount/tree/../escape", "mount/tree//double", "mount/tree/./dot", "mount/tree/nonempty/"]) {
  test(`unrepresentable remote key is rejected without data loss: ${JSON.stringify(key)}`, async () => {
    const { fs, client } = fixture();
    await seed(client, "mount/tree/", "");
    await seed(client, key, "data");
    await assert.rejects(removeFusePath(fs, "/tree", { recursive: true }), errno("ENOTSUP"));
    assert.equal(client.requests.some((request) => request.operation === "deleteObject"), false);
  });
}

test("nested file/prefix collisions are discovered during destructive preflight", async () => {
  const { fs, client } = fixture();
  await seed(client, "mount/tree/", "");
  await seed(client, "mount/tree/branch", "file");
  await seed(client, "mount/tree/branch/child", "child");
  await assert.rejects(removeFusePath(fs, "/tree", { recursive: true }), errno("ENOTSUP"));
  assert.equal(client.requests.some((request) => request.operation === "deleteObject"), false);
});

test("exclusive writes and appends use service preconditions and preserve bytes and user metadata", async () => {
  const { fs, client } = fixture();
  await writeFuseFile(fs, "/new", bytes("first"), { flag: "wx" });
  await assert.rejects(writeFuseFile(fs, "/new", bytes("second"), { flag: "wx" }), errno("EEXIST"));
  await assert.rejects(writeFuseFile(fs, "/new", bytes("second"), { flag: "ax" }), errno("EEXIST"));
  await client.putObject({ Bucket: "bucket", Key: "mount/meta", Body: new Uint8Array([0, 255]), Metadata: { custom: "preserved" } });
  await writeFuseFile(fs, "/meta", new Uint8Array([128]), { flag: "a" });
  assert.deepEqual(await readFuseFile(fs, "/meta"), new Uint8Array([0, 255, 128]));
  assert.deepEqual((await client.headObject({ Bucket: "bucket", Key: "mount/meta" })).Metadata, { custom: "preserved" });
  await writeFuseFile(fs, "/created", bytes("created"), { flag: "a" });
  assert.equal(text(await readFuseFile(fs, "/created")), "created");
  assert.equal(client.requests.some((request) => request.operation === "putObject" && (request.input as S3PutInput).IfMatch !== undefined), true);
});

test("concurrent append rejects a stale ETag instead of losing a competing write", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  let compete = false;
  const transport: S3Transport = {
    ...createS3Transport(client, client.capabilities),
    async putObject(input, options) {
      if (input.IfMatch && compete) {
        compete = false;
        await client.putObject({ Bucket: input.Bucket, Key: input.Key, Body: bytes("competitor") });
      }
      return client.putObject(input, options);
    },
  };
  const fs = createS3FuseFileSystem({ transport, bucket: "bucket", prefix: "mount" });
  await writeFuseFile(fs, "/file", bytes("original"));
  compete = true;
  await assert.rejects(writeFuseFile(fs, "/file", bytes("append"), { flag: "a" }), errno("EAGAIN"));
  assert.equal(text(await readFuseFile(fs, "/file")), "competitor");
});

test("concurrent exclusive create reports a conflict without overwriting the winner", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const transport: S3Transport = {
    ...createS3Transport(client, client.capabilities),
    async putObject(input, options) {
      if (input.IfNoneMatch) await client.putObject({ Bucket: input.Bucket, Key: input.Key, Body: bytes("winner") });
      return client.putObject(input, options);
    },
  };
  const fs = createS3FuseFileSystem({ transport, bucket: "bucket" });
  await assert.rejects(writeFuseFile(fs, "/file", bytes("loser"), { flag: "wx" }), errno("EEXIST"));
  assert.equal(text(await readFuseFile(fs, "/file")), "winner");
});

test("unsupported conditional operations fail rather than emulating unsafe check-then-write", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const transport = createS3Transport(client);
  const fs = createS3FuseFileSystem({ transport, bucket: "bucket", allowNonAtomicRename: true });
  await seed(client, "file", "ordinary");
  await assert.rejects(writeFuseFile(fs, "/file", bytes("append"), { flag: "a" }), errno("ENOTSUP"));
  await assert.rejects(writeFuseFile(fs, "/new", bytes("exclusive"), { flag: "wx" }), errno("ENOTSUP"));
  await assert.rejects(fs.publish!(fs.root, bytes("copy"), (async function* () { yield bytes("ordinary"); })(), { expected: null }), errno("ENOTSUP"));
  await assert.rejects(renameFusePath(fs, "/file", "/rename"), errno("ENOTSUP"));
});

test("copy preserves encoded keys and binary data through native publication", async () => {
  const { fs } = fixture();
  const source = "/space ? %2F # é";
  await writeFuseFile(fs, source, new Uint8Array([0, 255]));
  const copied = await runCopy(fs, source, "/copy");
  assert.equal(copied.exitCode, 0, copied.stderr);
  assert.deepEqual(await readFuseFile(fs, "/copy"), new Uint8Array([0, 255]));
  const same = await runCopy(fs, source, source);
  assert.equal(same.exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, source), new Uint8Array([0, 255]));
  const directory = await runCopy(fs, "/", "/copy");
  assert.equal(directory.exitCode, 1);
});

test("explicitly disabling non-atomic rename rejects before body or mutation requests", async () => {
  const { fs, client } = fixture({ allowNonAtomicRename: false });
  await seed(client, "mount/old", "retained");
  const start = client.requests.length;
  await assert.rejects(renameFusePath(fs, "/old", "/new"), errno("ENOTSUP"));
  assert.equal(client.requests.slice(start).some(request => ["getObject", "putObject", "copyObject", "deleteObject"].includes(request.operation)), false);
});

test("non-atomic rename copies all paginated objects before deleting any source", async () => {
  const { fs, client } = fixture({ allowNonAtomicRename: true }, { pageSize: 1 });
  await mkdirFusePath(fs, "/old/empty", { recursive: true });
  await writeFuseFile(fs, "/old/one", bytes("one"));
  await writeFuseFile(fs, "/old/two", new Uint8Array([0, 255]));
  await renameFusePath(fs, "/old", "/new");
  assert.equal(text(await readFuseFile(fs, "/new/one")), "one");
  assert.deepEqual(await readFuseFile(fs, "/new/two"), new Uint8Array([0, 255]));
  assert.deepEqual(await readFuseDirectory(fs, "/new/empty"), []);
  await assert.rejects(statFusePath(fs, "/old"), errno("ENOENT"));
  const mutations = client.requests.filter((request) => ["copyObject", "deleteObject"].includes(request.operation));
  assert.deepEqual(mutations.map((request) => request.operation), ["copyObject", "copyObject", "copyObject", "copyObject", "deleteObject", "deleteObject", "deleteObject", "deleteObject"]);
  assert.equal(mutations.filter((request) => request.operation === "deleteObject").every((request) => "IfMatch" in request.input), true);
});

test("rename rejects invalid directory moves and incompatible destinations without modifying source", async () => {
  const { fs } = fixture({ allowNonAtomicRename: true });
  await mkdirFusePath(fs, "/source");
  await writeFuseFile(fs, "/source/child", bytes("data"));
  await writeFuseFile(fs, "/file", bytes("file"));
  await mkdirFusePath(fs, "/dest");
  await writeFuseFile(fs, "/dest/child", bytes("other"));
  await assert.rejects(renameFusePath(fs, "/source", "/source/child/new"), errno("ENOTDIR"));
  await assert.rejects(renameFusePath(fs, "/source", "/file"), errno("ENOTDIR"));
  await assert.rejects(renameFusePath(fs, "/file", "/dest"), errno("EISDIR"));
  await assert.rejects(renameFusePath(fs, "/source", "/dest"), errno("ENOTEMPTY"));
  await assert.rejects(renameFusePath(fs, "/source", "/"), errno("EBUSY"));
  await renameFusePath(fs, "/source", "/source");
  await assert.rejects(renameFusePath(fs, "/file", "/file/"), errno("ENOTDIR"));
  assert.equal(text(await readFuseFile(fs, "/source/child")), "data");
});

test("rename may replace a file or empty directory and does not delete unrelated prefixes", async () => {
  const { fs, client } = fixture({ allowNonAtomicRename: true });
  await writeFuseFile(fs, "/old", bytes("new data"));
  await writeFuseFile(fs, "/target", bytes("old data"));
  await renameFusePath(fs, "/old", "/target");
  assert.equal(text(await readFuseFile(fs, "/target")), "new data");
  await seed(client, "mount/implicit/child", "child");
  await mkdirFusePath(fs, "/empty");
  await renameFusePath(fs, "/implicit", "/empty");
  assert.equal(text(await readFuseFile(fs, "/empty/child")), "child");
  await mkdirFusePath(fs, "/empty-source");
  await renameFusePath(fs, "/empty-source", "/empty-target");
  assert.deepEqual(await readFuseDirectory(fs, "/empty-target"), []);
});

test("copy failure during rename retains every source and reports completed destination copies", async () => {
  let copies = 0;
  const { fs, client } = fixture({ allowNonAtomicRename: true }, { authorize(request) {
    if (request.operation === "copyObject" && ++copies === 2) throw new S3ServiceError("AccessDenied", 403);
  } });
  await seed(client, "mount/source/a", "a");
  await seed(client, "mount/source/b", "b");
  await assert.rejects(renameFusePath(fs, "/source", "/dest"), (error: unknown) => {
    assert.ok(error instanceof S3RenameError);
    assert.equal(error.code, "EACCES");
    assert.equal(error.phase, "copy");
    assert.deepEqual(error.copiedKeys, ["mount/dest/a"]);
    assert.deepEqual(error.deletedKeys, []);
    return true;
  });
  assert.equal(text(await readFuseFile(fs, "/source/a")), "a");
  assert.equal(text(await readFuseFile(fs, "/source/b")), "b");
  assert.equal(client.requests.some((request) => request.operation === "deleteObject"), false);
});

test("delete failure during rename reports partial source deletion without rolling back destination copies", async () => {
  let deletes = 0;
  const { fs, client } = fixture({ allowNonAtomicRename: true }, { authorize(request) {
    if (request.operation === "deleteObject" && ++deletes === 2) throw new S3ServiceError("AccessDenied", 403);
  } });
  await seed(client, "mount/source/a", "a");
  await seed(client, "mount/source/b", "b");
  await assert.rejects(renameFusePath(fs, "/source", "/dest"), (error: unknown) => {
    assert.ok(error instanceof S3RenameError);
    assert.equal(error.phase, "delete");
    assert.deepEqual(error.copiedKeys, ["mount/dest/a", "mount/dest/b"]);
    assert.deepEqual(error.deletedKeys, ["mount/source/a"]);
    return true;
  });
  assert.equal(text(await readFuseFile(fs, "/dest/a")), "a");
  assert.equal(text(await readFuseFile(fs, "/dest/b")), "b");
  assert.equal(text(await readFuseFile(fs, "/source/b")), "b");
});

test("conditional rename deletion preserves a source concurrently changed after copy", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  let compete = true;
  const transport: S3Transport = {
    ...createS3Transport(client, client.capabilities),
    async deleteObject(input, options) {
      if (compete) {
        compete = false;
        await client.putObject({ Bucket: input.Bucket, Key: input.Key, Body: bytes("concurrent change") });
      }
      return client.deleteObject(input, options);
    },
  };
  const fs = createS3FuseFileSystem({ transport, bucket: "bucket", allowNonAtomicRename: true });
  await writeFuseFile(fs, "/source", bytes("original"));
  await assert.rejects(renameFusePath(fs, "/source", "/destination"), errno("EAGAIN"));
  assert.equal(text(await readFuseFile(fs, "/source")), "concurrent change");
  assert.equal(text(await readFuseFile(fs, "/destination")), "original");
});

test("unconfirmed CopyObject success never permits source deletion", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const transport: S3Transport = { ...createS3Transport(client, client.capabilities), async copyObject() { return {}; } };
  const fs = createS3FuseFileSystem({ transport, bucket: "bucket", allowNonAtomicRename: true });
  await writeFuseFile(fs, "/source", bytes("original"));
  await assert.rejects(renameFusePath(fs, "/source", "/destination"), errno("EIO"));
  assert.equal(client.requests.some((request) => request.operation === "deleteObject"), false);
  assert.equal(text(await readFuseFile(fs, "/source")), "original");
});

for (const [service, status, expected] of [
  ["AccessDenied", 403, "EACCES"], ["InvalidAccessKeyId", 403, "EACCES"], ["SignatureDoesNotMatch", 403, "EACCES"],
  ["ExpiredToken", 403, "EACCES"], ["SlowDown", 503, "EAGAIN"], ["RequestTimeout", 408, "ETIMEDOUT"],
  ["NotImplemented", 501, "ENOTSUP"], ["InternalError", 500, "EIO"], ["InvalidArgument", 400, "EINVAL"],
] as const) {
  test(`service error ${service} becomes ${expected} without exposing it as a missing file`, async () => {
    const { fs } = fixture({}, { authorize() { throw new S3ServiceError(service, status); } });
    await assert.rejects(statFusePath(fs, "/file"), errno(expected));
    await assert.rejects(removeFusePath(fs, "/file", { force: true }), errno(expected));
  });
}

test("missing bucket rejects reads and writes without being provisioned", async () => {
  const { fs, client } = fixture({ bucket: "missing" });
  await assert.rejects(readFuseDirectory(fs, "/"), errno("ENOENT"));
  await assert.rejects(writeFuseFile(fs, "/file", bytes("value")), errno("ENOENT"));
  await removeFusePath(fs, "/file", { force: true });
  assert.equal(client.requests.some((request) => request.operation === "deleteObject"), false);
  await assert.rejects(client.headObject({ Bucket: "missing", Key: "mount/file" }), { code: "NoSuchBucket" });
});

test("readOnly policy blocks mutations before body or mutation calls", async () => {
  const { fs, client } = fixture({ readOnly: true, allowNonAtomicRename: true });
  await seed(client, "mount/file", "retained");
  const start = client.requests.length;
  const actions = [
    () => writeFuseFile(fs, "/file", bytes("value")), () => writeFuseFile(fs, "/file", bytes("value"), { flag: "a" }),
    () => mkdirFusePath(fs, "/dir"), () => removeFusePath(fs, "/file", { force: true }),
    () => fs.publish!(fs.root, bytes("b"), (async function* () { yield bytes("value"); })(), { expected: null }),
  ];
  for (const action of actions) await assert.rejects(action(), errno("EROFS"));
  assert.equal(client.requests.slice(start).some(request => ["getObject", "putObject", "copyObject", "deleteObject"].includes(request.operation)), false);
});

test("abort signals are checked before IO and passed through the transport", async () => {
  const { fs, client } = fixture();
  const signal = AbortSignal.abort();
  await assert.rejects(statFusePath(fs, "/", { signal }), error => error === signal.reason);
  await assert.rejects(writeFuseFile(fs, "/file", bytes("value"), { signal }), error => error === signal.reason);
  assert.equal(client.requests.length, 0);
  const controller = new AbortController();
  const transport: S3Transport = {
    ...createS3Transport(client),
    async listObjectsV2(_input, options) {
      assert.ok(options?.abortSignal);
      controller.abort();
      throw new Error("transport aborted");
    },
  };
  const aborting = createS3FuseFileSystem({ transport, bucket: "bucket" });
  await assert.rejects(statFusePath(aborting, "/file", { signal: controller.signal }), error => error === controller.signal.reason);
});

test("read limits and invalid flags fail; valid creation modes persist as metadata", async () => {
  const { fs } = fixture({ maxReadBytes: 4 });
  await writeFuseFile(fs, "/file", bytes("1234"));
  assert.equal(text(await readFuseFile(fs, "/file", { maxBytes: 4 })), "1234");
  await assert.rejects(readFuseFile(fs, "/file", { maxBytes: 3 }), errno("EFBIG"));
  await assert.rejects(readFuseFile(fs, "/file", { maxBytes: -1 }), errno("EINVAL"));
  await assert.rejects(writeFuseFile(fs, "/file", bytes("5"), { flag: "a" }), errno("EFBIG"));
  await writeFuseFile(fs, "/created", bytes("data"), { mode: 0o600 });
  await mkdirFusePath(fs, "/dir", { mode: 0o700 });
  assert.equal((await statFusePath(fs, "/created")).mode! & 0o7777, 0o600);
  assert.equal((await statFusePath(fs, "/dir")).mode! & 0o7777, 0o700);
  assert.equal((await fs.getattr(fs.root)).permissions, false);
  await assert.rejects(writeFuseFile(fs, "/invalid", bytes("value"), { mode: -1 }), errno("EINVAL"));
  await assert.rejects(writeFuseFile(fs, "/file", bytes("value"), { flag: "invalid" as "w" }), errno("EINVAL"));
});

test("read accepts SDK-style binary streams and byte-array transforms but rejects corrupt bodies", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  await seed(client, "file", "1234");
  const stream = createS3FuseFileSystem({ bucket: "bucket", transport: {
    ...createS3Transport(client, { streamingRead: false }), async getObject(input, options) {
      return { ...await client.headObject(input, options), ContentLength: 4, Body: (async function* () { yield new Uint8Array([0, 255]); yield new Uint8Array([128, 10]); })() };
    },
  } });
  assert.deepEqual(await readFuseFile(stream, "/file"), new Uint8Array([0, 255, 128, 10]));
  const converted = createS3FuseFileSystem({ bucket: "bucket", transport: {
    ...createS3Transport(client, { streamingRead: false }), async getObject(input, options) { return { ...await client.headObject(input, options), ContentLength: 4, Body: { async transformToByteArray() { return bytes("1234"); } } }; },
  } });
  assert.equal(text(await readFuseFile(converted, "/file")), "1234");
  for (const output of [{}, { ContentLength: 4, Body: bytes("bad") }, { Body: "text is not binary" }]) {
    const broken = createS3FuseFileSystem({ bucket: "bucket", transport: {
      ...createS3Transport(client, { streamingRead: false }), async getObject(input, options) { return { ...await client.headObject(input, options), ...output } as never; },
    } });
    await assert.rejects(readFuseFile(broken, "/file"), errno("EIO"));
  }
});

test("overlong response stops consumption and closes the iterator", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  await seed(client, "file", "1234");
  let closed = false;
  const fs = createS3FuseFileSystem({ bucket: "bucket", maxReadBytes: 4, transport: {
    ...createS3Transport(client, { streamingRead: false }), async getObject(input, options) {
      return { ...await client.headObject(input, options), Body: (async function* () {
        try { yield bytes("1234"); yield bytes("5"); throw new Error("must not consume further"); }
        finally { closed = true; }
      })() };
    },
  } });
  await assert.rejects(readFuseFile(fs, "/file", { maxBytes: 4 }), errno("EIO"));
  assert.equal(closed, true);
});

test("oversized GET response closes the SDK-style body when HEAD became stale", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  await seed(client, "file", "1");
  const body = Readable.from([bytes("12345678")]);
  const fs = createS3FuseFileSystem({ bucket: "bucket", maxReadBytes: 4, transport: {
    ...createS3Transport(client, { streamingRead: false }), async getObject(input, options) { return { ...await client.headObject(input, options), Body: body, ContentLength: 8 }; },
  } });
  await assert.rejects(readFuseFile(fs, "/file", { maxBytes: 4 }), errno("EIO"));
  assert.equal(body.destroyed, true);
});

test("unsupported POSIX capabilities never report successful emulation", async () => {
  const { fs } = fixture();
  await writeFuseFile(fs, "/file", bytes("data"));
  for (const action of [
    () => setattrFusePath(fs, "/file", { mode: 0o600 }), () => symlinkFusePath(fs, "/file", "/link"),
    () => linkFusePath(fs, "/file", "/link"),
  ]) await assert.rejects(action(), errno("ENOTSUP"));
  await assert.rejects(readFuseFileStream(fs, "/missing")[Symbol.asyncIterator]().next(), errno("ENOENT"));
  await writeFuseFile(fs, "/file", bytes("data"));
  await assert.rejects(readlinkFusePath(fs, "/file"), errno("EINVAL"));
  await accessFusePath(fs, "/file");
  await accessFusePath(fs, "/file", 4);
  await accessFusePath(fs, "/file", 2);
  assert.equal((await statFusePath(fs, "/file")).permissions, false);
  await assert.rejects(accessFusePath(fs, "/file", 1), errno("EACCES"));
  await assert.rejects(accessFusePath(fs, "/file", 8), errno("EINVAL"));
});

test("source changes before server-side copy are not copied or deleted", async () => {
  const client = new MockS3Client({ buckets: ["bucket"] });
  const transport: S3Transport = {
    ...createS3Transport(client, client.capabilities),
    async copyObject(input, options) {
      await client.putObject({ Bucket: input.Bucket, Key: "source", Body: bytes("changed before copy") });
      return client.copyObject(input, options);
    },
  };
  const fs = createS3FuseFileSystem({ transport, bucket: "bucket", allowNonAtomicRename: true });
  await writeFuseFile(fs, "/source", bytes("original"));
  await assert.rejects(renameFusePath(fs, "/source", "/target"), (error: unknown) => {
    assert.ok(error instanceof S3RenameError);
    assert.equal(error.phase, "copy");
    assert.equal(error.code, "EAGAIN");
    assert.deepEqual(error.copiedKeys, []);
    return true;
  });
  assert.equal(text(await readFuseFile(fs, "/source")), "changed before copy");
  assert.equal(client.requests.some((request) => request.operation === "deleteObject"), false);
});

test("missing source ETags and multipart sizes fail rename before mutation", async () => {
  for (const variant of ["etag", "size"] as const) {
    const client = new MockS3Client({ buckets: ["bucket"] });
    await seed(client, "source", "original");
    const transport: S3Transport = {
      ...createS3Transport(client, client.capabilities),
      async headObject(input, options) {
        const head = await client.headObject(input, options);
        return variant === "etag" ? { ...head, ETag: undefined } : { ...head, ContentLength: 5_000_000_001 };
      },
    };
    const fs = createS3FuseFileSystem({ transport, bucket: "bucket", allowNonAtomicRename: true });
    await assert.rejects(renameFusePath(fs, "/source", "/target"), errno("ENOTSUP"));
    assert.equal(client.requests.some((request) => request.operation === "copyObject" || request.operation === "deleteObject"), false);
  }
});

test("mounted-prefix policy covers every operation including copy source and root probes", async () => {
  const { fs, client } = fixture({ allowNonAtomicRename: true }, { authorize(request) {
    const input = request.input;
    if (input.Bucket !== "bucket") throw new S3ServiceError("AccessDenied", 403);
    if ("Key" in input && !input.Key.startsWith("mount/")) throw new S3ServiceError("AccessDenied", 403);
    if ("Prefix" in input && !input.Prefix?.startsWith("mount/")) throw new S3ServiceError("AccessDenied", 403);
    if ("CopySource" in input && !decodeURIComponent(input.CopySource).startsWith("bucket/mount/")) throw new S3ServiceError("AccessDenied", 403);
  } });
  await mkdirFusePath(fs, "/nested");
  await writeFuseFile(fs, "/nested/file", bytes("safe"));
  const copied = await runCopy(fs, "/nested/file", "/copy");
  assert.equal(copied.exitCode, 0, copied.stderr);
  await renameFusePath(fs, "/copy", "/renamed");
  await removeFusePath(fs, "/nested", { recursive: true });
  assert.equal(text(await readFuseFile(fs, "/renamed")), "safe");
  await assert.rejects(client.putObject({ Bucket: "bucket", Key: "outside", Body: bytes("forbidden") }), { name: "AccessDenied" });
});
