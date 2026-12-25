import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";

const input = Buffer.from("aGl0Cv9oaXQK", "base64");

async function run(args: string[], env: Record<string, string>, bytes = input) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", bytes);
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  const result = await createGrepCommand().execute({
    command: "grep", args, cwd: "/", env, fs, stdin: toByteSource(bytes),
    stdout: { async write(chunk) { stdout.push(Buffer.from(chunk)); } },
    stderr: { async write(chunk) { stderr.push(Buffer.from(chunk)); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

// Recorded GNU grep C-locale bytes, including the NUL record delimiter.
for (const [flags, expected] of [
  [[], input],
  [["-I"], input],
  [["-z"], Buffer.from("aGl0Cv9oaXQKAA==", "base64")],
  [["-znbo"], Buffer.from("MTowOmhpdAAxOjU6aGl0AA==", "base64")],
  [["-a"], input],
  [["-E"], input],
  [["-F"], input],
] as const) test(`grep C preserves invalid UTF-8 subject bytes: ${flags.join(" ")}`, async () => {
  for (const file of [[], ["a"]]) {
    assert.deepEqual(await run([...flags, "hit", ...file], { LC_ALL: "C" }), {
      exitCode: 0, stdout: expected, stderr: "",
    });
  }
});

for (const env of [
  { LC_ALL: "POSIX", LC_CTYPE: "C.UTF-8" },
  { LC_ALL: "", LC_CTYPE: "C", LANG: "C.UTF-8" },
  { LANG: "POSIX" },
]) test(`grep byte classification honors locale precedence: ${JSON.stringify(env)}`, async () => {
  assert.deepEqual(await run(["-I", "hit", "a"], env), {
    exitCode: 0, stdout: input, stderr: "",
  });
});

test("grep C retains NUL binary reporting and explicit text mode", async () => {
  const bytes = Buffer.from("hit\0hit\n");
  for (const flags of [[], ["-E"], ["-F"]]) {
    const result = await run([...flags, "hit", "a"], { LC_ALL: "C" }, bytes);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout.length, 0);
    assert.match(result.stderr, /binary file matches/);
  }
  assert.deepEqual(await run(["-I", "hit", "a"], { LC_ALL: "C" }, bytes), {
    exitCode: 1, stdout: Buffer.alloc(0), stderr: "",
  });
  assert.deepEqual(await run(["-a", "hit", "a"], { LC_ALL: "C" }, bytes), {
    exitCode: 0, stdout: bytes, stderr: "",
  });
});

test("grep retains UTF-8 locale binary classification", async () => {
  const result = await run(["hit", "a"], { LC_ALL: "C.UTF-8", LANG: "C" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr, /binary file matches/);
});
