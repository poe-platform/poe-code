import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createUnexpandCommand } from "./index.js";

async function run(args: readonly string[], env: Record<string, string>, files: Record<string, string>, input = "") {
  const fs = createMemoryFuseFileSystem();
  for (const [name, text] of Object.entries(files)) await writeFuseFile(fs, `/${name}`, new TextEncoder().encode(text));
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createUnexpandCommand().execute({
    command: "unexpand", args: values.args, argumentValues: values, cwd: "/", env, fs,
    stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  for (const [name, text] of Object.entries(files)) {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/${name}`)), text);
  }
  return { exitCode: result.exitCode, stdout, stderr };
}

// GNU coreutils 9.5 getopt_long stops at the first operand whenever
// POSIXLY_CORRECT is present, including when its value is empty.
for (const value of ["1", ""]) {
  test(`unexpand treats options after a filename as files with POSIXLY_CORRECT=${JSON.stringify(value)}`, async () => {
    const env = { POSIXLY_CORRECT: value };
    assert.deepEqual(await run(["file", "-a"], env, { file: "        a       b\n", "-a": "        c       d\n" }), {
      exitCode: 0, stdout: "\ta       b\n\tc       d\n", stderr: "",
    });
    const missing = await run(["file", "-a"], env, { file: "        a       b\n" });
    assert.equal(missing.stdout, "\ta       b\n");
    assert.equal(missing.exitCode, 1);
    assert.ok(missing.stderr.includes("-a"), missing.stderr);
    assert.ok(missing.stderr.toLowerCase().includes("no such file or directory"), missing.stderr);
  });

  test(`unexpand preserves leading options and stdin operands with POSIXLY_CORRECT=${JSON.stringify(value)}`, async () => {
    const env = { POSIXLY_CORRECT: value };
    assert.deepEqual(await run(["-a", "file"], env, { file: "        a       b\n" }), {
      exitCode: 0, stdout: "\ta\tb\n", stderr: "",
    });
    assert.deepEqual(await run(["-", "--tabs=4"], env, { "--tabs=4": "        c\n" }, "        a       b\n"), {
      exitCode: 0, stdout: "\ta       b\n\tc\n", stderr: "",
    });
  });
}

test("unexpand permutes options by default and preserves explicit option termination", async () => {
  assert.deepEqual(await run(["file", "-a"], {}, { file: "        a       b\n", "-a": "ignored\n" }), {
    exitCode: 0, stdout: "\ta\tb\n", stderr: "",
  });
  assert.deepEqual(await run(["--", "file", "-a"], {}, { file: "        a       b\n", "-a": "        c\n" }), {
    exitCode: 0, stdout: "\ta       b\n\tc\n", stderr: "",
  });
});
