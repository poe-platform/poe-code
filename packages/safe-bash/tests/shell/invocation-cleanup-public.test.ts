import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bindPeerArtifact } from "../plugins/qualified-current-release/peer.mjs";

test("private checkout cannot qualify cleanup without an explicit canonical peer artifact", () => {
  const repository = fileURLToPath(new URL("../../", import.meta.url));
  assert.throws(() => bindPeerArtifact({ root: repository }), /An explicit canonical peer artifact is required/);
});
