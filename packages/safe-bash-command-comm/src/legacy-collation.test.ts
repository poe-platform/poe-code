import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createCommCommand } from "./index.js";

async function run(left: number[], right: number[], args: string[], env: Record<string, string>) {
 const fs = createMemoryFuseFileSystem();
 await writeFuseFile(fs, "/left", Uint8Array.from(left));
 await writeFuseFile(fs, "/right", Uint8Array.from(right));
 const stdout: number[] = [], stderr: number[] = [];
 const result = await createCommCommand().execute({
  command: "comm", args: [...args, "/left", "/right"], cwd: "/", env, fs,
  stdin: toByteSource(""), signal: new AbortController().signal,
  stdout: { async write(bytes) { stdout.push(...bytes); } },
  stderr: { async write(bytes) { stderr.push(...bytes); } },
 });
 assert.deepEqual([...await readFuseFile(fs, "/left")], left);
 assert.deepEqual([...await readFuseFile(fs, "/right")], right);
 return { exitCode: result.exitCode, stdout, stderr };
}

// Recorded GNU comm 9.4 / glibc en_US.ISO-8859-1 results.
for (const separator of [10, 0]) {
 test(`comm distinguishes Latin-1 records, separator=${separator}`, async () => {
  const left = [0xe9, separator], right = [0xf6, separator];
  const flags = separator === 0 ? ["-z"] : [];
  const env = { LC_ALL: "en_US.ISO-8859-1" };
  assert.deepEqual(await run(left, right, flags, env), {
   exitCode: 0, stdout: [...left, 9, ...right], stderr: [],
  });
  assert.deepEqual(await run(left, right, [...flags, "-12"], env), { exitCode: 0, stdout: [], stderr: [] });
  assert.deepEqual(await run(left, right, [...flags, "-123", "--total"], env), {
   exitCode: 0, stdout: [...new TextEncoder().encode("1\t1\t0\ttotal"), separator], stderr: [],
  });
 });
}

for (const env of [
 { LC_ALL: "en_US.ISO-8859-1", LC_COLLATE: "C" },
 { LC_ALL: "", LC_COLLATE: "en_US.iso88591", LC_CTYPE: "C.utf8" },
 { LANG: "en_US.ISO8859-1", LC_ALL: "", LC_COLLATE: "" },
]) {
 test(`comm uses Latin-1 collation for merging and order checks: ${JSON.stringify(env)}`, async () => {
  assert.deepEqual(await run([0xe9, 10, 122, 10], [0xe9, 10], ["--check-order"], env), {
   exitCode: 0, stdout: [9, 9, 0xe9, 10, 122, 10], stderr: [],
  });
  assert.deepEqual(await run([122, 10, 0xe9, 10], [], ["--check-order"], env), {
   exitCode: 1, stdout: [122, 10], stderr: [...new TextEncoder().encode("comm: file 1 is not in sorted order\n")],
  });
 });
}

test("comm keeps Latin-1 control bytes distinct", async () => {
 assert.deepEqual(await run([0x80, 10], [0x81, 10], [], { LC_ALL: "en_US.ISO-8859-1" }), {
  exitCode: 0, stdout: [0x80, 10, 9, 0x81, 10], stderr: [],
 });
});

for (const env of [
 { LC_ALL: "en_US.unknown-encoding" },
 { LC_ALL: "en_US.SHIFT_JIS" },
 { LC_COLLATE: "en_US.utf8", LC_CTYPE: "en_US.unknown-encoding" },
]) {
 test(`comm uses byte order for unsupported codesets: ${JSON.stringify(env)}`, async () => {
  assert.deepEqual(await run([90, 10], [97, 10], [], env), {
   exitCode: 0, stdout: [90, 10, 9, 97, 10], stderr: [],
  });
 });
}
