import assert from "node:assert/strict";
import { test } from "node:test";
import { createS3FuseFileSystem } from "../../../../src/fs/s3/index.js";
import { createS3HttpTransport } from "../../../../src/fs/s3/http/index.js";
import { assertSnapshotProfile } from "./assertions.js";

test("snapshot profile does not enable unverified HTTP conditions or issue requests", async () => {
  let requests = 0;
  const transport = createS3HttpTransport({
    endpoint: "https://example.test", region: "us-east-1",
    credentials: { accessKeyId: "fixture", secretAccessKey: "fixture" },
    request() { requests++; throw new Error("network is forbidden in this construction-only control"); },
  });
  const fs = createS3FuseFileSystem({ transport, bucket: "safe-workflows" });
  assertSnapshotProfile(await fs.getattr(fs.root));

  assert.equal(transport.capabilities?.conditionalPut, false);
  assert.equal(transport.capabilities?.conditionalCopy, false);
  assert.equal(transport.capabilities?.conditionalDelete, false);
  assert.equal(requests, 0);
});
