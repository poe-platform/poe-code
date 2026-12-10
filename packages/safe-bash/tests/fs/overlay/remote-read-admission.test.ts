import { readFuseFile, resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, MockS3Client, createOverlayFuseFileSystem, createS3FuseFileSystem } from "../../../src/index.js";

test("overlay reads a retained S3 lower and isolates copy-up from remote storage", async () => {
  const transport = new MockS3Client({ buckets: ["overlay-identity"] });
  const lower = createS3FuseFileSystem({ transport, bucket: "overlay-identity" });
  await writeFuseFile(lower, "/input", Buffer.from("Original"));
  const overlay = createOverlayFuseFileSystem({ lower, upper: createMemoryFuseFileSystem() });
  assert.equal(Buffer.from(await readFuseFile(overlay, "/input")).toString(), "Original");
  const before = await resolveFusePath(lower, "/input");
  try {
    await writeFuseFile(overlay, "/input", Buffer.from(" changed"), { flag: "a" });
    assert.equal(Buffer.from(await readFuseFile(lower, "/input")).toString(), "Original");
    assert.equal((await lower.getattr(before.ino)).revision, before.attr.revision);
    assert.equal(Buffer.from(await readFuseFile(overlay, "/input")).toString(), "Original changed");
  } finally { await before.forget(); }
});
