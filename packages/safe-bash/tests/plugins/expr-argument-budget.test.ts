import assert from "node:assert/strict";
import { test } from "node:test";
import { toByteSource } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createExprCommand } from "../../src/commands/expr/index.js";

test("bundled expr rejects exhausted argument work before scanning or writing output", async () => {
  const argument = "abcdefghijklmnop";
  const context = {
    command: "expr", args: [argument], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() { assert.fail("rejected expr wrote stdout"); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  };
  let stderr = "";
  let visits = 0;
  const charCodeAt = String.prototype.charCodeAt;
  String.prototype.charCodeAt = function (index: number): number {
    if (this === argument) visits++;
    return charCodeAt.call(this, index);
  };
  try {
    const result = await createExprCommand({ limits: { maxSteps: 1 } }).execute(context);
    assert.equal(result.exitCode, 3);
  } finally {
    String.prototype.charCodeAt = charCodeAt;
  }
  assert.equal(stderr, "expr: evaluation work limit exceeded\n");
  assert.equal(visits, 0);
});
