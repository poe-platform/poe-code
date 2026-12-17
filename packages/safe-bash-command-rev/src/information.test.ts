import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createRevCommand, type RevCommandsOptions } from "./index.js";

async function run(args: string[], env: Record<string, string> = {}, options: RevCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("abc\n"));
  await writeFuseFile(fs, "/--help", new TextEncoder().encode("def\n"));
  const values = createCommandArguments(args);
  let stdout = "", stderr = "", reads = 0;
  const result = await createRevCommand(options).execute({
    command: "rev", args: values.args, argumentValues: values, cwd: "/", env, fs,
    stdin: { async *[Symbol.asyncIterator]() { reads++; yield new TextEncoder().encode("unexpected stdin"); } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.equal(reads, 0, "must not read stdin");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input")), "abc\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/--help")), "def\n");
  return { exitCode: result.exitCode, stdout, stderr };
}

// util-linux 2.41 rev uses getopt_long: information exits immediately, options
// permute around operands, and -- (or POSIXLY_CORRECT) ends option recognition.
for (const option of ["-h", "--help", "--hel", "-hV", "-hunknown", "-0h"]) {
  test(`rev ${option} prints help before accessing input`, async () => {
    const result = await run(["missing", option, "--unknown"], { LANG: "unsupported" });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    for (const text of ["Usage: rev", "-h, --help", "-V, --version", "standard input"])
      assert.ok(result.stdout.includes(text), result.stdout);
  });
}
for (const option of ["-V", "--version", "--ver", "-Vh", "-0V"]) {
  test(`rev ${option} prints implementation information`, async () => {
    assert.deepEqual(await run(["missing", option, "--help"]), {
      exitCode: 0, stdout: "rev (safe-bash virtual implementation)\n", stderr: "",
    });
  });
}
for (const args of [["-x", "--help"], ["input", "--unknown"], ["--help=yes"], ["--version=yes"]]) {
  test(`rev rejects ${args.join(" ")} before reading files`, async () => {
    const result = await run(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("option"), result.stderr);
  });
}
test("rev respects -- and POSIX option boundaries while reversing files", async () => {
  for (const [args, env] of [
    [["input", "--", "--help"], {}],
    [["input", "--help"], { POSIXLY_CORRECT: "" }],
  ] as const) {
    assert.deepEqual(await run([...args], env), { exitCode: 0, stdout: "cba\nfed\n", stderr: "" });
  }
});
test("rev still reverses an ordinary file", async () => {
  assert.deepEqual(await run(["input"]), { exitCode: 0, stdout: "cba\n", stderr: "" });
});

test("rev information preserves output and argument limits", async () => {
  for (const limits of [{ maxOutputBytes: 1 }, { maxArgumentBytes: 1 }]) {
    const result = await run(["--help"], {}, { limits });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
  }
});
