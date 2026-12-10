import assert from "node:assert/strict";
import { FsError, toFsError } from "@poe-platform/safe-fs/core";
import { FsError as LegacyFsError } from "poe-code/safe-fs";

const error = new LegacyFsError("ENOENT", { path: "/missing" });
const canonical = toFsError(error);
assert.ok(canonical instanceof FsError);
assert.equal(canonical.code, error.code);
assert.equal(canonical.path, error.path);
if (!(error instanceof FsError)) assert.equal(canonical.cause, error);
console.log("Legacy filesystem errors normalize at the canonical adapter boundary");
