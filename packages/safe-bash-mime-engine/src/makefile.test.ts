import assert from "node:assert/strict";
import { test } from "node:test";
import { binary, classify } from "./classify.js";

// Recorded with file/libmagic 5.45, LC_ALL=C, TZ=UTC.
test("Makefile all targets retain human and MIME classification", () => {
  for (const text of ["all:\n\techo hi\n", "# build\nall: a\n\techo hi\n", "#\n".repeat(99) + "all:\n\techo hi\n"]) {
    assert.deepEqual(classify(Buffer.from(text), true), {
      description: "makefile script, ASCII text", mime: "text/x-makefile", encoding: "us-ascii",
    });
  }
});

test("Makefile recognition requires a line-start all target within 100 lines", () => {
  for (const text of [" all:\n\techo hi\n", "small:\n\techo hi\n", "text all:\n\techo hi\n", "#\n".repeat(100) + "all:\n\techo hi\n"]) {
    assert.equal(classify(Buffer.from(text), true).mime, "text/plain", text);
  }
  const bytes = Buffer.from("all:\n\techo hi\n");
  assert.equal(classify(bytes, true, { exclude: new Set(["soft"]) }).mime, "text/plain");
  assert.equal(classify(bytes, true, { parameters: { regex: 3 } }).mime, "text/plain");
  assert.deepEqual(classify(Buffer.concat([bytes, Buffer.from([0])]), true), binary);
});
