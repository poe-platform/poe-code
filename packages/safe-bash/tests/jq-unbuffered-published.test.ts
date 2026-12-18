import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createJqCommand } from "../src/commands/jq/index.js";

test("bundled jq awaits each unbuffered raw field result", async () => {
  const fs = createMemoryFuseFileSystem();
  const writes: string[] = [];
  let release!: () => void;
  let start!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { start = resolve; });
  const execution = createJqCommand().execute({
    command: "jq", args: ["-re", "--unbuffered", ".x"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: toByteSource('{"x":"a"}\n{"x":"b"}\n'),
    stdout: { write(bytes) {
      writes.push(new TextDecoder().decode(bytes));
      start();
      return writes.length === 1 ? pending : Promise.resolve();
    } },
    stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  try {
    try {
      await started;
      assert.deepEqual(writes, ["a\n"]);
    } finally { release(); }
    assert.equal((await execution).exitCode, 0);
    assert.deepEqual(writes, ["a\n", "b\n"]);
  } finally { await fs.destroy(); }
});
