import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type ByteSource } from "safe-bash-contracts";
import { createColCommand, type ColCommandsOptions } from "./index.js";
import cases from "./overlap-cases.json" with { type: "json" };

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

// Byte-for-byte output captured from util-linux col 2.39.3, LC_ALL=C.UTF-8.
for (const c of cases) test(`col overlapping cells: ${JSON.stringify(c.args)} ${JSON.stringify(c.input)}`, async () => {
  const expected = {exitCode: 0, stdout: c.stdout, stderr: c.stderr};
  assert.deepEqual(await run(c.args, c.input), expected);
  const input: ByteSource = {async *[Symbol.asyncIterator]() {
    for (const byte of new TextEncoder().encode(c.input)) yield Uint8Array.of(byte);
  }};
  assert.deepEqual(await run(c.args, input), expected);
});

test("col releases cells omitted by overlapping wide characters", async () => {
  const input = "界\r X  Y\n".repeat(100);
  assert.deepEqual(await run(["-bl1"], input, {limits: {maxRecordBytes: 100}}), {
    exitCode: 0, stdout: "界\n".repeat(100), stderr: "",
  });
});
