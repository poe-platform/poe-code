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

// Recorded GNU grep 3.11 regular-file output: retain the valid first row.
for (const flags of [[], ["-G"], ["-F"], ["-I"], ["-GI"], ["-FI"]]) {
  test(`grep retains matches before an invalid UTF-8 row: ${flags.join(" ")}`, async () => {
    assert.deepEqual(await run([...flags, "hit", "a"], { LC_ALL: "C.UTF-8", LANG: "C" }), {
      exitCode: 0, stdout: Buffer.from("aGl0Cg==", "base64"),
      stderr: flags.some(flag => flag.includes("I")) ? "" : "grep: a: binary file matches\n",
    });
  });
}

for (const flags of [[], ["-I"]]) {
  test(`grep invalid UTF-8 row without an earlier match: ${flags.join(" ")}`, async () => {
    const ignoreBinary = flags.includes("-I");
    assert.deepEqual(await run([...flags, "hit", "a"], { LC_ALL: "C.UTF-8" }, input.subarray(4)), {
      exitCode: ignoreBinary ? 1 : 0, stdout: Buffer.alloc(0),
      stderr: ignoreBinary ? "" : "grep: a: binary file matches\n",
    });
    assert.deepEqual(await run([...flags, "absent", "a"], { LC_ALL: "C.UTF-8" }), {
      exitCode: 1, stdout: Buffer.alloc(0), stderr: "",
    });
  });
}

// Recorded GNU grep 3.11 output: invalid bytes outside -o matches are not printed.
for (const [flags, expected] of [
  [["-znbo"], Buffer.from("MTowOmhpdAAxOjU6aGl0AA==", "base64")],
  [["-zFnbo"], Buffer.from("MTowOmhpdAAxOjU6aGl0AA==", "base64")],
  [["-zInbo"], Buffer.from("MTowOmhpdAAxOjU6aGl0AA==", "base64")],
  [["-nbo"], Buffer.from("1:0:hit\n2:5:hit\n")],
] as const) test(`grep UTF-8 only-matching prints safe spans: ${flags.join(" ")}`, async () => {
  for (const file of [[], ["a"]]) {
    assert.deepEqual(await run([...flags, "hit", ...file], { LC_ALL: "C.UTF-8" }), {
      exitCode: 0, stdout: expected, stderr: "",
    });
  }
});

test("grep UTF-8 only-matching retains NUL binary suppression", async () => {
  const result = await run(["-nbo", "hit", "a"], { LC_ALL: "C.UTF-8" }, Buffer.from("hit\0hit\n"));
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr, /binary file matches/);
});

test("grep UTF-8 suppresses a binary NUL-delimited whole record", async () => {
  const result = await run(["-znb", "hit", "a"], { LC_ALL: "C.UTF-8" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr, /binary file matches/);
});

for (const [flags, stdout, stderr] of [
  ["-zFob", Buffer.alloc(0), "grep: (standard input): binary file matches\n"],
  ["-zIFob", Buffer.alloc(0), ""],
  ["-zaFob", Buffer.from([48, 58, 255, 0]), ""],
] as const) test(`grep UTF-8 only-matching handles invalid matched bytes: ${flags}`, async () => {
  assert.deepEqual(await run([flags, "-f", "a"], { LC_ALL: "C.UTF-8" }, Buffer.from([0xff])), {
    exitCode: 0, stdout, stderr,
  });
});
