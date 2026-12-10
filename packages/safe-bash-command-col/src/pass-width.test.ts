import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type ByteSource } from "safe-bash-contracts";
import { createColCommand, type ColCommandsOptions } from "./index.js";
import cases from "./pass-width-cases.json" with { type: "json" };

async function run(args: string[], input: string | ByteSource, options: ColCommandsOptions = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createColCommand(options).execute({
    command: "col", args, cwd: "/", env: { LC_ALL: "C.UTF-8" }, fs: createMemoryFuseFileSystem(),
    stdin: typeof input === "string" ? toByteSource(input) : input,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: new AbortController().signal,
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

// Signed control widths follow util-linux at positive columns. At column zero,
// retain our bounded rendering behavior instead of unsigned native wraparound.
for (const c of cases) test(`col pass width: ${JSON.stringify(c.args)} ${JSON.stringify(c.input)}`, async () => {
  const expected = {exitCode: 0, stdout: c.stdout, stderr: c.stderr};
  assert.deepEqual(await run(c.args, c.input), expected);
  const input: ByteSource = {async *[Symbol.asyncIterator]() {
    for (const byte of new TextEncoder().encode(c.input)) yield Uint8Array.of(byte);
  }};
  assert.deepEqual(await run(c.args, input), expected);
});

for (const limits of [{ maxOutputBytes: 5 }, { maxSteps: 5 }, { maxRecordBytes: 1 }]) {
  test(`col bounds retained control spacing: ${JSON.stringify(limits)}`, async () => {
    const result = await run(["-px"], "a\x07 b\n", { limits });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /limit exceeded/u);
  });
}
