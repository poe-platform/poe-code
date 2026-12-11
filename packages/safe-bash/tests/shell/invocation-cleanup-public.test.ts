import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bindPeerArtifact } from "../plugins/qualified-current-release/peer.mjs";

test("standalone package cannot qualify the legacy canonical peer profile", () => {
  const repository = fileURLToPath(new URL("../../", import.meta.url));
  assert.throws(() => bindPeerArtifact({ root: repository }), /Canonical published peer range must remain explicit/);
});
