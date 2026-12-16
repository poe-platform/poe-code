import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGetoptCommand, evalSyncGetopt } from "./index.js";

// util-linux 2.39.3 treats a returned '?' as an error, even when declared.
for (const { name, args, stdout, exitCode } of [
  { name: "declared question mark", args: ["-o", "?", "--", "-?"], stdout: " --\n", exitCode: 1 },
  { name: "question mark with a required argument", args: ["-o", "?:a", "--", "-?", "value", "-a"], stdout: " -a --\n", exitCode: 1 },
  { name: "quiet question mark", args: ["-Q", "-o", "?", "--", "-?"], stdout: "", exitCode: 1 },
  { name: "ordinary short option", args: ["-o", "?a", "--", "-a"], stdout: " -a --\n", exitCode: 0 },
  { name: "question mark operand", args: ["-o", "?", "--", "--", "-?"], stdout: " -- '-?'\n", exitCode: 0 },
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
    assert.deepEqual({ exitCode: result.exitCode, stdout: actualStdout, stderr: actualStderr }, { exitCode, stdout, stderr: "" });
    assert.equal(evalSyncGetopt(args, {}), exitCode === 0 ? stdout.slice(0, -1) : undefined);
  });
}
