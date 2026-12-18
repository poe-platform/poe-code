import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type ByteSource } from "safe-bash-contracts";
import { run } from "./test-helpers.js";

for (const [name, flags, filter, input, output] of [
  ["JSON", ["-c"], ".", "1\n", "1\n"],
  ["slurp", ["-c", "--slurp"], ".", "1\n", "[1]\n"],
  ["stream", ["-c", "--stream"], ".", "1\n", "[[],1]\n"],
  ["sequence", ["-c", "--seq"], ".", "\x1e1\n", "\x1e1\n"],
  ["input", ["-cn"], "input,input?", "1\n", "1\n"],
  ["inputs", ["-cn"], "[inputs]", "1\n", "[1]\n"],
  ["raw", ["-Rc"], ".", "1\n", '"1"\n'],
] as const) {
  for (const reiterable of [true, false]) {
    test(`repeated stdin is consumed once for ${name} (${reiterable ? "toByteSource" : "one-shot"})`, async () => {
      const source = toByteSource(input);
      const stdin = reiterable ? source : (async function* () { yield* source; })();
      const result = await run([...flags, filter, "-", "-"], stdin);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, output);
    });
  }
}

for (const maxInputBytes of [32, 31]) {
  test(`repeated stdin preserves later files and aggregate byte limit ${maxInputBytes}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/later.json", new TextEncoder().encode("2" + " ".repeat(14) + "\n"));
    let acquired = 0;
    const stdin: ByteSource = {
      [Symbol.asyncIterator]() {
        acquired++;
        return toByteSource("1" + " ".repeat(14) + "\n")[Symbol.asyncIterator]();
      },
    };
    const result = await run(["-c", ".", "-", "-", "/later.json", "-"], stdin,
      { limits: { maxInputBytes } }, { fs });
    assert.equal(acquired, 1);
    assert.equal(result.exitCode, maxInputBytes === 32 ? 0 : 5, result.stderr);
    if (maxInputBytes === 32) {
      assert.equal(result.stdout, "1\n2\n");
      assert.equal(result.stderr, "");
    } else {
      assert.match(result.stderr, /maxInputBytes/);
    }
  });
}

test("early input return closes stdin without draining or reopening it", async () => {
  let acquired = 0;
  let closed = 0;
  const stdin: ByteSource = {
    async *[Symbol.asyncIterator]() {
      acquired++;
      try {
        yield new TextEncoder().encode("1\n");
        assert.fail("early return must not request another chunk");
      } finally { closed++; }
    },
  };
  const result = await run(["-cn", "first(inputs)", "-", "-"], stdin);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "1\n");
  assert.equal(acquired, 1);
  assert.equal(closed, 1);
});

test("cancellation closes stdin without reopening it", async () => {
  const controller = new AbortController();
  const reason = new Error("stop stdin read");
  let acquired = 0;
  let closed = 0;
  const stdin: ByteSource = {
    async *[Symbol.asyncIterator]() {
      acquired++;
      try {
        yield new TextEncoder().encode("1\n");
        controller.abort(reason);
        yield new Uint8Array();
      } finally { closed++; }
    },
  };
  await assert.rejects(run(["-c", ".", "-", "-"], stdin, {}, { signal: controller.signal }),
    error => error === reason);
  assert.equal(acquired, 1);
  assert.equal(closed, 1);
});
