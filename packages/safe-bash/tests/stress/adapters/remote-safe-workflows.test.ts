import { mkdirFusePath, readFuseDirectory, readFuseFile, removeFusePath, rmdirFusePath, statFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { FsError } from "../../../src/contracts/errors.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { MockS3Client, createS3FuseFileSystem } from "../../../src/fs/s3/index.js";
import type { MockS3Request } from "../../../src/fs/s3/index.js";
import { createWebDavFuseFileSystem } from "../../../src/fs/webdav/index.js";
import { binary, errno } from "../../fs/conformance/fixtures.js";
import { MockDav } from "../../fs/webdav/mock.js";
import { assertExactMarkerRemoval, assertSnapshotProfile } from "./s3-snapshot-profile/assertions.js";
import type { ObjectSnapshot } from "./s3-snapshot-profile/assertions.js";

type RemoteFixture = {
  fs: FuseFileSystem;
  mutations(): number;
} & ({
  rmdirProfile: "snapshot-marker";
  bucket: string;
  mutationRequests(): readonly MockS3Request[];
  snapshot(): Promise<ObjectSnapshot[]>;
} | {
  rmdirProfile: "unsupported";
  snapshot(): Promise<unknown>;
});

const profiles: { name: string; cleanupDescription: string; create(): RemoteFixture }[] = [
  { name: "s3", cleanupDescription: "snapshot rmdir deletes only the empty marker", create() {
    const bucket = "safe-workflows";
    const mock = new MockS3Client({ buckets: [bucket] });
    return {
      rmdirProfile: "snapshot-marker",
      bucket,
      fs: createS3FuseFileSystem({ transport: mock, bucket }),
      mutations: () => mock.requests.filter(request => ["putObject", "copyObject", "deleteObject"].includes(request.operation)).length,
      mutationRequests: () => mock.requests.filter(request => ["putObject", "copyObject", "deleteObject"].includes(request.operation)),
      async snapshot() {
        const result: ObjectSnapshot[] = [];
        for (const entry of (await mock.listObjectsV2({ Bucket: bucket })).Contents ?? []) {
          assert.ok(typeof entry.Key === "string");
          const object = await mock.getObject({ Bucket: bucket, Key: entry.Key });
          assert.ok(object.Body instanceof Uint8Array);
          result.push({ key: entry.Key, body: object.Body, metadata: object.Metadata, etag: object.ETag });
        }
        return result;
      },
    };
  } },
  { name: "webdav", cleanupDescription: "unsupported empty rmdir has no effects", create() {
    const mock = new MockDav();
    return {
      rmdirProfile: "unsupported",
      fs: createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch }),
      mutations: () => mock.requests.filter(request => !["PROPFIND", "GET", "HEAD"].includes(request.init.method!)).length,
      async snapshot() { return structuredClone(mock.files); },
    };
  } },
];

for (const profile of profiles) {
  test(`${profile.name}: named-file cleanup leaves parents and ${profile.cleanupDescription}`, async () => {
    const fixture = profile.create();
    const { fs } = fixture;
    const nested = "/work/scratch/nested";
    await mkdirFusePath(fs, nested, { recursive: true });
    await writeFuseFile(fs, `${nested}/owned-file`, binary);
    await writeFuseFile(fs, "/sentinel", new Uint8Array([255, 3]));
    await removeFusePath(fs, `${nested}/owned-file`);
    await assert.rejects(statFusePath(fs, `${nested}/owned-file`), errno("ENOENT"));
    assert.deepEqual(await readFuseDirectory(fs, nested), []);
    assert.ok(fs.rmdir);
    if (fixture.rmdirProfile === "snapshot-marker") {
      assertSnapshotProfile(await statFusePath(fs, "/work"));
      const before = await fixture.snapshot();
      const mutations = fixture.mutations();
      await rmdirFusePath(fs, nested);
      assertExactMarkerRemoval(before, await fixture.snapshot(), fixture.mutationRequests().slice(mutations), {
        Bucket: fixture.bucket, Key: `${nested.slice(1)}/`, IfMatch: before.find(entry => entry.key === `${nested.slice(1)}/`)!.etag!,
      });
      for (const path of ["/work", "/work/scratch"]) assert.equal((await statFusePath(fs, path)).type, "directory");
      await assert.rejects(statFusePath(fs, nested), errno("ENOENT"));
    } else {
      assert.notEqual((await statFusePath(fs, "/work")).snapshotRmdir, true);
      const before = await fixture.snapshot();
      const mutations = fixture.mutations();
      await assert.rejects(rmdirFusePath(fs, nested), error => {
        assert.ok(error instanceof FsError);
        assert.equal(error.code, "ENOTSUP");
        assert.equal(error.syscall, "rmdir");
        assert.equal(error.path, nested);
        return true;
      });
      assert.equal(fixture.mutations(), mutations);
      assert.deepEqual(await fixture.snapshot(), before);
      for (const path of ["/work", "/work/scratch", nested]) assert.equal((await statFusePath(fs, path)).type, "directory");
    }
    assert.deepEqual(await readFuseFile(fs, "/sentinel"), new Uint8Array([255, 3]));
  });

  test(`${profile.name}: explicitly destructive subtree deletion is distinct from empty-only removal`, async () => {
    const { fs } = profile.create();
    await mkdirFusePath(fs, "/discard/nested", { recursive: true });
    await writeFuseFile(fs, "/discard/nested/child", binary);
    await writeFuseFile(fs, "/discard-neighbor", new Uint8Array([7, 255]));
    await removeFusePath(fs, "/discard", { recursive: true });
    await assert.rejects(statFusePath(fs, "/discard"), errno("ENOENT"));
    await assert.rejects(statFusePath(fs, "/discard/nested/child"), errno("ENOENT"));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["discard-neighbor"]);
    assert.deepEqual(await readFuseFile(fs, "/discard-neighbor"), new Uint8Array([7, 255]));
  });

  test(`${profile.name}: bounded memory staging publishes named bytes exclusively and cleans only local parents`, async () => {
    const { fs: remote } = profile.create();
    const local = createMemoryFuseFileSystem();
    const signal = new AbortController().signal;
    await mkdirFusePath(local, "/work/scratch/nested", { recursive: true, signal });
    await writeFuseFile(local, "/work/scratch/nested/result", binary, { signal });
    await mkdirFusePath(remote, "/output", { signal });
    const payload = await readFuseFile(local, "/work/scratch/nested/result", { maxBytes: binary.length, signal });
    await writeFuseFile(remote, "/output/result", payload, { flag: "wx", signal });
    assert.deepEqual(await readFuseFile(remote, "/output/result", { maxBytes: binary.length, signal }), binary);
    await assert.rejects(writeFuseFile(remote, "/output/result", new Uint8Array([9]), { flag: "wx", signal }), errno("EEXIST"));
    assert.deepEqual(await readFuseFile(remote, "/output/result"), binary);
    await removeFusePath(local, "/work/scratch/nested/result", { signal });
    for (const path of ["/work/scratch/nested", "/work/scratch", "/work"]) await rmdirFusePath(local, path, { signal });
    assert.deepEqual(await readFuseDirectory(local, "/"), []);
    assert.deepEqual((await readFuseDirectory(remote, "/")).map(entry => new TextDecoder().decode(entry.name)), ["output"]);
    assert.deepEqual((await readFuseDirectory(remote, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["result"]);
    assert.deepEqual(await readFuseFile(remote, "/output/result"), binary);
  });
}
