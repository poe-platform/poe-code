import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGetoptCommand, evalSyncGetopt } from "./index.js";

// util-linux 2.39.3 dispatches short byte 1 as NON_OPT and normalizes optarg.
for (const { name, args, stdout, sync } of [
  { name: "without an argument", args: ["-o", "\x01", "--", "-\x01"], stdout: " '' --\n", sync: undefined },
  { name: "with a required argument", args: ["-o", "\x01:", "--", "-\x01", "v"], stdout: " 'v' --\n", sync: undefined },
  { name: "with an optional inline argument", args: ["-o", "\x01::", "--", "-\x01v"], stdout: " 'v' --\n", sync: undefined },
  { name: "ordinary short option", args: ["-o", "\x01a", "--", "-a"], stdout: " -a --\n", sync: " -a --" },
  { name: "after the option terminator", args: ["-o", "\x01", "--", "--", "-\x01"], stdout: " -- '-\x01'\n", sync: " -- '-\x01'" },
]) {
  test(`getopt non-option return byte ${name}`, async () => {
    const values = createCommandArguments(args);
    const output: number[] = [];
    const errors: number[] = [];
    const result = await createGetoptCommand().execute({
      command: "getopt", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
      stdout: { async write(bytes) { output.push(...bytes); } },
      stderr: { async write(bytes) { errors.push(...bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(output, [...new TextEncoder().encode(stdout)]);
    assert.deepEqual(errors, []);
    assert.equal(evalSyncGetopt(args, {}), sync);
  });
}
