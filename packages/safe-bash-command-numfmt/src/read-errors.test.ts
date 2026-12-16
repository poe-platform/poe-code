import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError } from "safe-bash-contracts";
import { createNumfmtCommand } from "./index.js";

async function run(input: string, failure?: Error, args = ["--to=iec"]) {
  const output: Uint8Array[] = [];
  const errors: Uint8Array[] = [];
  let retired = 0;
  const result = await createNumfmtCommand().execute({
    command: "numfmt", args, cwd: "/", env: { LC_ALL: "C" },
    fs: createMemoryFuseFileSystem(),
    stdin: { async *[Symbol.asyncIterator]() {
      try {
        if (input) yield Buffer.from(input);
        if (failure) throw failure;
      } finally { retired++; }
    } },
    stdout: { async write(chunk) { output.push(chunk.slice()); } },
    stderr: { async write(chunk) { errors.push(chunk.slice()); } },
    signal: new AbortController().signal,
  });
  assert.equal(retired, 1);
  return { ...result, stdout: Buffer.concat(output).toString(), stderr: Buffer.concat(errors).toString() };
}

// GNU numfmt reports ferror(stdin) with EXIT_FAILURE, before its conversion status.
for (const [code, message] of [
  ["EIO", "Input/output error"],
  ["EISDIR", "Is a directory"],
  ["EBADF", "Bad file descriptor"],
  ["EACCES", "Permission denied"],
  ["EFBIG", "File too large"],
] as const) {
  for (const [input, stdout] of [["", ""], ["1024\n", "1.0K\n"], ["1024\n2048", "1.0K\n2.0K"]] as const) {
    test(`numfmt fails on ${code} after ${JSON.stringify(input)}`, async () => {
      assert.deepEqual(await run(input, new FsError(code)), {
        exitCode: 1, stdout, stderr: `numfmt: error reading input: ${message}\n`,
      });
    });
  }
}

test("numfmt succeeds at EOF, preserving a final unterminated record", async () => {
  assert.deepEqual(await run("1024\n2048"), { exitCode: 0, stdout: "1.0K\n2.0K", stderr: "" });
  assert.deepEqual(await run(""), { exitCode: 0, stdout: "", stderr: "" });
});

for (const mode of ["fail", "warn", "ignore"]) {
  test(`numfmt read errors take precedence over --invalid=${mode}`, async () => {
    const args = ["--to=iec", "--debug", `--invalid=${mode}`];
    const warning = mode === "ignore" ? "" : "numfmt: invalid number: 'bad'\n";
    assert.deepEqual(await run("bad\n1024\n", new FsError("EIO"), args), {
      exitCode: 1, stdout: "bad\n1.0K\n", stderr: warning + "numfmt: error reading input: Input/output error\n",
    });
    assert.deepEqual(await run("bad\n1024\n", undefined, args), {
      exitCode: mode === "fail" ? 2 : 0, stdout: "bad\n1.0K\n",
      stderr: warning + "numfmt: failed to convert some of the input numbers\n",
    });
  });
}

test("numfmt preserves unrecognized input failures", async () => {
  const failure = new Error("host input failure");
  await assert.rejects(run("1024\n", failure), error => error === failure);
});
