import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type ByteSource } from "safe-bash-contracts";
import { Session } from "safe-bash-text-stream-engine/stream-inspection/shared";
import { createColrmCommand, type ColrmLimits } from "./index.js";

async function run(input: string | ByteSource, limits: Partial<ColrmLimits> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createColrmCommand({ limits }).execute({
    command: "colrm", args: ["2", "4"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: typeof input === "string" ? toByteSource(input) : input,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

test("colrm batches retained text, Unicode and newlines for encoding", async t => {
  const input = toByteSource("abcdeé界🙂\n".repeat(32));
  const encode = TextEncoder.prototype.encode;
  let encodes = 0;
  t.mock.method(TextEncoder.prototype, "encode", function(this: TextEncoder, text = "") {
    encodes++;
    return encode.call(this, text);
  });
  assert.deepEqual(await run(input),
    { exitCode: 0, stdout: "aeé界🙂\n".repeat(32), stderr: "" });
  assert.ok(encodes < 8, `encoded ${encodes} individual fragments`);
});

for (const [maximum, expected] of [[1, "a"], [2, "ae"], [3, "ae"], [4, "aeé"], [5, "aeé"], [7, "aeé界"]] as const) {
  test(`colrm preserves complete accepted characters at output budget ${maximum}`, async () => {
    const result = await run("abcdeé界🙂\n", { maxOutputBytes: maximum });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, expected);
    assert.match(result.stderr, /output limit exceeded/u);
  });
}

for (const size of [1, 2, 3, 7, 16]) {
  test(`colrm batches across ${size}-byte UTF-8 input chunks`, async () => {
    const bytes = Buffer.from("abcdeé界🙂\n".repeat(4));
    const input: ByteSource = { async *[Symbol.asyncIterator]() {
      for (let offset = 0; offset < bytes.length; offset += size) yield bytes.subarray(offset, offset + size);
    } };
    assert.deepEqual(await run(input, { maxChunkBytes: size }),
      { exitCode: 0, stdout: "aeé界🙂\n".repeat(4), stderr: "" });
  });
}

test("colrm flushes accepted output before an input failure", async () => {
  const input: ByteSource = { async *[Symbol.asyncIterator]() {
    yield Buffer.from("abcdeé界🙂\n");
    throw new Error("source failed");
  } };
  const result = await run(input);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "aeé界🙂\n");
  assert.equal(result.stderr, "colrm: internal error\n");
});


test("colrm charges printable spans without per-character calls", async context => {
  const step = context.mock.method(Session.prototype, "step");
  assert.deepEqual(await run("A".repeat(40000)),
    { exitCode: 0, stdout: "A".repeat(39997), stderr: "" });
  assert.equal(step.mock.calls.reduce((sum, call) => sum + (call.arguments[0] ?? 1), 0), 79999);
  assert.ok(step.mock.callCount() < 400, `stepped ${step.mock.callCount()} individual fragments`);
});
