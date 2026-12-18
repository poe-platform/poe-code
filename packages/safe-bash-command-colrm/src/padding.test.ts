import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type ByteSource, type ByteSink } from "safe-bash-contracts";
import { createColrmCommand, type ColrmLimits } from "./index.js";

async function run(args: string[], stdin: ByteSource, limits: Partial<ColrmLimits> = {},
  signal = new AbortController().signal, stdout?: ByteSink) {
  const output: Uint8Array[] = [], errors: Uint8Array[] = [];
  const result = await createColrmCommand({ limits }).execute({
    command: "colrm", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin,
    stdout: stdout ?? { async write(bytes) { output.push(bytes.slice()); } },
    stderr: { async write(bytes) { errors.push(bytes.slice()); } }, signal,
  });
  return { ...result, stdout: Buffer.concat(output).toString(), stderr: Buffer.concat(errors).toString() };
}

for (const size of [128, 256, 512]) {
  for (const deferred of [true, false]) {
    test(`colrm bounds ${size}-column padding allocation (deferred: ${deferred})`, async t => {
      let closed = false, reads = 0;
      const input: ByteSource = { async *[Symbol.asyncIterator]() {
        try {
          for (let offset = 0; offset < size; offset += 16) { reads++; yield Buffer.alloc(16, 97); }
          reads++;
          yield Buffer.from("Z");
          assert.fail("read after padding rejection");
        } finally { closed = true; }
      } };
      const encode = TextEncoder.prototype.encode;
      let largestPadding = 0;
      t.mock.method(TextEncoder.prototype, "encode", function(this: TextEncoder, text = "") {
        if (text.startsWith(" ")) largestPadding = Math.max(largestPadding, text.length);
        return encode.call(this, text);
      });
      const repeat = String.prototype.repeat;
      t.mock.method(String.prototype, "repeat", function(this: string, count: number) {
        if (String(this) === " ") largestPadding = Math.max(largestPadding, count);
        return repeat.call(this, count);
      });
      // Deferred padding needs the following retained character. Moving the
      // start back one column triggers padding in the last ASCII input chunk.
      const result = await run([String(size - (deferred ? 0 : 1)), "1"], input,
        { maxChunkBytes: 16, maxOutputBytes: size });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /output limit exceeded/u);
      assert.ok(largestPadding <= 16, `constructed ${largestPadding} padding bytes before admission`);
      assert.equal(result.stdout.length, size);
      assert.equal(result.stdout, "a".repeat(size - (deferred ? 1 : 2)) + " ".repeat(deferred ? 1 : 2));
      assert.equal(reads, size / 16 + (deferred ? 1 : 0));
      assert.ok(closed);
    });
  }
}

// Recorded util-linux 2.41 behavior, including tabs and delayed trailing padding.
for (const [input, expected] of [
  ["abcdZ\n", "abc  Z\n"],
  ["abc\tZ\n", "abc      Z\n"],
  ["a\tZ\n", "a        Z\n"],
  ["abcd\n", "abc\n"],
] as const) test(`colrm preserves reversed ranges for ${JSON.stringify(input)}`, async () => {
  assert.deepEqual(await run(["4", "2"], toByteSource(input), { maxOutputBytes: expected.length }),
    { exitCode: 0, stdout: expected, stderr: "" });
});

test("colrm charges streamed padding against the work budget before publication", async () => {
  const result = await run(["4", "2"], toByteSource("abcdZ"), { maxSteps: 10 });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /step limit exceeded/u);
  assert.equal(result.stdout, "abc ");
  assert.deepEqual(await run(["4", "2"], toByteSource("abcdZ"), { maxSteps: 13 }),
    { exitCode: 0, stdout: "abc  Z", stderr: "" });
});

for (const abort of [false, true]) {
  test(`colrm ${abort ? "cancels" : "resumes"} padding under sink backpressure`, { timeout: 2000 }, async () => {
    const controller = new AbortController();
    const reason = new Error("cancel pending padding");
    let reads = 0, closed = false, writes = 0;
    const input: ByteSource = { async *[Symbol.asyncIterator]() {
      try {
        for (let index = 0; index < 4; index++) { reads++; yield Buffer.alloc(16, 97); }
        reads++; yield Buffer.from("Z");
        reads++; yield Buffer.from("tail\n");
      } finally { closed = true; }
    } };
    let release!: () => void, notify!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const reached = new Promise<void>(resolve => { notify = resolve; });
    const chunks: Uint8Array[] = [];
    let held = false;
    const execution = run(["64", "1"], input, { maxChunkBytes: 16 }, controller.signal, {
      async write(bytes) {
        writes++;
        assert.ok(bytes.length <= 16);
        chunks.push(bytes.slice());
        if (!held && bytes.includes(32)) {
          held = true;
          notify();
          await pending;
        }
      },
    });
    try {
      await reached;
      const blockedWrites = writes;
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(reads, 5);
      assert.equal(writes, blockedWrites);
      assert.equal(closed, false);
      if (abort) {
        controller.abort(reason);
        await assert.rejects(execution, error => error === reason);
        assert.equal(reads, 5);
        assert.equal(writes, blockedWrites);
      } else {
        release();
        const result = await execution;
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(Buffer.concat(chunks).toString(), "a".repeat(63) + " ".repeat(63) + "Ztail\n");
        assert.equal(reads, 6);
      }
      assert.ok(closed);
    } finally {
      release();
      controller.abort(reason);
      await execution.catch(() => {});
    }
  });
}
