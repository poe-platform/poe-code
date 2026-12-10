import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeResult, encodeResult } from "./fuse-wire.js";

test("native metadata preserves special inode modes without treating them as regular files", () => {
  // Retained metadata carries both its type and raw POSIX mode explicitly.
  for (const [mode, type] of [[0o020600, "character"], [0o010600, "fifo"], [0o140600, "socket"]]) {
    const stat = decodeResult("getattr", encodeResult("getattr", { type, mode, size: 0n }));
    assert.equal(stat.type, type); assert.equal(stat.mode, mode); assert.notEqual(stat.type, "file");
  }
});
