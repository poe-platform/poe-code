import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./test-helpers.js";

test("cmp can label decoded operands without changing their file access", async () => {
  const options = { inputLabels: ["/dev/fd/5", "-"] as const };
  assert.deepEqual(await run(["left", "right"], Buffer.from("a"), Buffer.from("b"), {}, options), {
    exitCode: 1, stdout: "/dev/fd/5 - differ: char 1, line 1\n", stderr: "",
  });
  assert.deepEqual(await run(["left", "right"], Buffer.from("a"), Buffer.from("ab"), {}, options), {
    exitCode: 1, stdout: "", stderr: "cmp: EOF on '/dev/fd/5' after byte 1, in line 1\n",
  });
  assert.deepEqual(await run(["left", "right"], Buffer.from("ab"), Buffer.from("a"), {}, options), {
    exitCode: 1, stdout: "", stderr: "cmp: EOF on '-' after byte 1, in line 1\n",
  });
  assert.deepEqual(await run(["left", "right"], Buffer.from("a"), Buffer.from("a"), {}, options), {
    exitCode: 0, stdout: "", stderr: "",
  });
});
