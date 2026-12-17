import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "safe-bash-contracts";
import { readlinkDiagnostic } from "./commands/readlink-diagnostic.js";

test("readlink diagnostics render the filesystem hard-link limit", () => {
  assert.equal(readlinkDiagnostic(new FsError("EMLINK"), {}, "file"), "file: Too many links");
});
