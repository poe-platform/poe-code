import { readFuseFile, removeFusePath, rmdirFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { setImmediate as turn } from "node:timers/promises";
import test from "node:test";
import { FsError } from "../../../src/contracts/errors.js";
import type { ErrnoCode } from "../../../src/contracts/errors.js";
import { MockS3Client, createS3FuseFileSystem, S3ServiceError, createS3Transport } from "../../../src/fs/s3/index.js";

function rejected(code: ErrnoCode, path: string, syscall = "rmdir"): (error: unknown) => boolean {
  return error => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, code);
    assert.equal(error.syscall, syscall);
    assert.equal(error.path, path);
    return true;
  };
}

function fixture() {
  const client = new MockS3Client({ buckets: ["bucket"], pageSize: 1 });
  const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket", prefix: "mount", pageSize: 1 });
  const seed = (key: string, body = new Uint8Array()) => client.putObject({ Bucket: "bucket", Key: key, Body: body });
  return { client, fs, seed };
}

function noMutations(client: MockS3Client, start: number): void {
  assert.ok(client.requests.slice(start).every(request => ["headObject", "listObjectsV2"].includes(request.operation)));
}

for (const path of ["/file", "/file/", "/file/child"]) {
  test(`rmdir rejects file path ${path} without effects`, async () => {
    const { client, fs, seed } = fixture();
    const body = new Uint8Array([0, 255, 1]);
    await seed("mount/file", body);
    const start = client.requests.length;
    await assert.rejects(rmdirFusePath(fs, path), rejected("ENOTDIR", path, path === "/file/child" ? "resolve" : "rmdir"));
    noMutations(client, start);
    assert.deepEqual(await readFuseFile(fs, "/file"), body);
  });
}

for (const path of ["/missing", "/missing/child"]) {
  test(`rmdir preserves requested missing path ${path}`, async () => {
    const { client, fs } = fixture();
    await assert.rejects(rmdirFusePath(fs, path), rejected("ENOENT", path));
    noMutations(client, 0);
  });
}

for (const child of ["file", "nested/file", "child/"]) {
  for (const explicit of [false, true]) {
    test(`rmdir rejects ${explicit ? "explicit" : "implicit"} directory containing ${child}`, async () => {
      const { client, fs, seed } = fixture();
      if (explicit) await seed("mount/dir/");
      await seed(`mount/dir/${child}`);
      const start = client.requests.length;
      await assert.rejects(rmdirFusePath(fs, "/dir"), rejected("ENOTEMPTY", "/dir"));
      noMutations(client, start);
      await client.headObject({ Bucket: "bucket", Key: `mount/dir/${child}` });
      if (explicit) await client.headObject({ Bucket: "bucket", Key: "mount/dir/" });
    });
  }
}

for (const conditional of [false, true]) {
  test(`snapshot rmdir deletes only the empty marker with conditionalDelete=${conditional}`, async () => {
    const { client, seed } = fixture();
    await seed("mount/empty/");
    const marker = await client.headObject({ Bucket: "bucket", Key: "mount/empty/" });
    await seed("mount/empty-neighbor/file", new Uint8Array([7]));
    await seed("mount-other/empty/file", new Uint8Array([8]));
    const transport = createS3Transport(client, conditional ? client.capabilities : {});
    const fs = createS3FuseFileSystem({ transport, bucket: "bucket", prefix: "mount" });
    await seed("mount/other/");
    const path = "/other/../empty/";
    const start = client.requests.length;
    await rmdirFusePath(fs, path);
    assert.deepEqual(client.requests.slice(start).filter(request => request.operation === "deleteObject").map(request => request.input),
      [{ Bucket: "bucket", Key: "mount/empty/", ...(conditional ? { IfMatch: marker.ETag } : {}) }]);
    await assert.rejects(client.headObject({ Bucket: "bucket", Key: "mount/empty/" }), { code: "NoSuchKey" });
    await client.headObject({ Bucket: "bucket", Key: "mount/empty-neighbor/file" });
    await client.headObject({ Bucket: "bucket", Key: "mount-other/empty/file" });
    assert.equal((await fs.getattr(fs.root)).snapshotRmdir, true);
  });
}

test("a child created after the empty listing survives successful marker removal", async () => {
  const { client, seed } = fixture();
  await seed("mount/empty/");
  const requests: string[] = [];
  const base = createS3Transport(client, client.capabilities);
  let created = false;
  const fs = createS3FuseFileSystem({ bucket: "bucket", prefix: "mount", transport: {
    ...base,
    headObject: (input, options) => { requests.push("head"); return base.headObject(input, options); },
    listObjectsV2: async (input, options) => {
      requests.push("list");
      const snapshot = await base.listObjectsV2(input, options);
      if (!created && input.Prefix === "mount/empty/" && input.Delimiter === "/") {
        await seed("mount/empty/new-child", new Uint8Array([9]));
        created = true;
      }
      return snapshot;
    },
    deleteObject: (input, options) => { requests.push("delete"); return base.deleteObject(input, options); },
    putObject: (input, options) => { requests.push("put"); return base.putObject(input, options); },
    copyObject: (input, options) => { requests.push("copy"); return base.copyObject(input, options); },
  } });
  await rmdirFusePath(fs, "/empty");
  assert.equal(created, true);
  assert.equal(requests.filter(operation => operation === "delete").length, 1);
  assert.ok(requests.every(operation => operation === "head" || operation === "list" || operation === "delete"));
  assert.deepEqual(await readFuseFile(fs, "/empty/new-child"), new Uint8Array([9]));
  await assert.rejects(client.headObject({ Bucket: "bucket", Key: "mount/empty/" }), { code: "NoSuchKey" });
  assert.equal((await statFusePath(fs, "/empty")).type, "directory");
});

test("pre-abort, read-only mode, and root protection make no requests", async () => {
  const { client, fs } = fixture();
  const signal = AbortSignal.abort(new Error("stop"));
  await assert.rejects(rmdirFusePath(fs, "/empty", { signal }), error => error === signal.reason);
  await assert.rejects(rmdirFusePath(fs, "/", { signal }), error => error === signal.reason);
  await assert.rejects(rmdirFusePath(fs, "/"), rejected("EBUSY", "/"));
  const readOnly = createS3FuseFileSystem({ transport: client, bucket: "bucket", readOnly: true });
  await assert.rejects(rmdirFusePath(readOnly, "/empty"), rejected("EROFS", "/empty"));
  assert.equal(client.requests.length, 0);
});

for (const phase of ["head", "list"] as const) {
  test(`rmdir cancels an uncooperative ${phase} and observes late rejection`, { timeout: 2000 }, async () => {
    const { client, seed } = fixture();
    await seed("mount/empty/");
    const start = client.requests.length;
    const controller = new AbortController();
    let enter!: (signal: AbortSignal | undefined) => void;
    const entered = new Promise<AbortSignal | undefined>(resolve => { enter = resolve; });
    let rejectPending!: (error: Error) => void;
    const pending = new Promise<never>((_resolve, reject) => { rejectPending = reject; });
    const base = createS3Transport(client, client.capabilities);
    const fs = createS3FuseFileSystem({ bucket: "bucket", prefix: "mount", transport: {
      ...base,
      headObject: (input, options) => {
        if (phase === "head" && input.Key === "mount/empty") { enter(options?.abortSignal); return pending; }
        return base.headObject(input, options);
      },
      listObjectsV2: (input, options) => {
        if (phase === "list" && input.Prefix === "mount/empty/" && input.Delimiter === "/") {
          enter(options?.abortSignal); return pending;
        }
        return base.listObjectsV2(input, options);
      },
    } });
    const checking = assert.rejects(rmdirFusePath(fs, "/empty", { signal: controller.signal }), error => error === controller.signal.reason);
    const transportSignal = await entered;
    assert.ok(transportSignal);
    controller.abort(new Error("stop pending inspection"));
    assert.equal(transportSignal.aborted, true);
    assert.equal(transportSignal.reason, controller.signal.reason);
    try { await checking; }
    finally { rejectPending(new Error("late host failure")); }
    await turn();
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    noMutations(client, start);
    await client.headObject({ Bucket: "bucket", Key: "mount/empty/" });
  });
}

test("rmdir propagates listing authorization errors with the requested path and cause", async () => {
  const { client, seed } = fixture();
  await seed("mount/empty/");
  const cause = new S3ServiceError("AccessDenied", 403);
  const base = createS3Transport(client, client.capabilities);
  const fs = createS3FuseFileSystem({ bucket: "bucket", prefix: "mount", transport: {
    ...base,
    listObjectsV2: (input, options) => input.Prefix === "mount/empty/"
      ? Promise.reject(cause) : base.listObjectsV2(input, options),
  } });
  const start = client.requests.length;
  await assert.rejects(rmdirFusePath(fs, "/empty/"), error => {
    rejected("EACCES", "/empty/")(error);
    assert.ok(error instanceof FsError && error.cause instanceof FsError);
    assert.equal(error.cause.cause, cause);
    return true;
  });
  noMutations(client, start);
});

test("native unlink and rmdir remove a file and an empty marker", async () => {
  const { fs, seed } = fixture();
  await seed("mount/file", new Uint8Array([1]));
  await seed("mount/empty/");
  await removeFusePath(fs, "/file", { recursive: false });
  await rmdirFusePath(fs, "/empty");
  await assert.rejects(statFusePath(fs, "/file"), { code: "ENOENT" });
  await assert.rejects(statFusePath(fs, "/empty"), { code: "ENOENT" });
});
