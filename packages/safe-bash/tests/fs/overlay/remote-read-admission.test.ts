import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, MockS3Client, createOverlayFuseFileSystem, createS3FuseFileSystem } from "../../../src/index.js";

test("overlay rejects an S3 lower without retained file and ancestor identities", async () => {
  const transport = new MockS3Client({ buckets: ["overlay-identity"] });
  const lower = createS3FuseFileSystem({ transport, bucket: "overlay-identity" });
  await writeFuseFile(lower, "/input", Buffer.from("Original"));
  const overlay = createOverlayFuseFileSystem({ lower, upper: createMemoryFuseFileSystem() });
  await assert.rejects(readFuseFile(overlay, "/input"), { code: "ENOTSUP" });
});
