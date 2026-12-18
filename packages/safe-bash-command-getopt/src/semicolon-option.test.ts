import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGetoptCommand, evalSyncGetopt } from "./index.js";

// glibc 2.38 rejects ';' as a short option even when declared in the optstring.
for (const { name, args, stdout, stderr = "", exitCode = 0, sync } of [
  {
    name: "declared semicolon", args: ["-o", ";", "--", "-;"],
    stdout: " --\n", stderr: "getopt: invalid option -- ';'\n", exitCode: 1,
  },
  {
    name: "semicolon after a valid short option", args: ["-o", "a;", "--", "-a;"],
    stdout: " -a --\n", stderr: "getopt: invalid option -- ';'\n", exitCode: 1,
  },
  {
    name: "valid short option with a declared semicolon", args: ["-o", "a;", "--", "-a"],
    stdout: " -a --\n", sync: " -a --",
  },
  {
    name: "semicolon operand", args: ["-o", ";", "--", "--", "-;"],
    stdout: " -- '-;'\n", sync: " -- '-;'",
  },
]) {
  test(`getopt ${name}`, async () => {
    const values = createCommandArguments(args);
    let actualStdout = "", actualStderr = "";
    const result = await createGetoptCommand().execute({
      command: "getopt", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
      stdout: { async write(bytes) { actualStdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { actualStderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout: actualStdout, stderr: actualStderr }, { exitCode, stdout, stderr });
    assert.equal(evalSyncGetopt(args, {}), sync);
  });
}
