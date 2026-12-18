import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGetoptCommand, evalSyncGetopt } from "./index.js";

// Short options are individual UTF-8 bytes in util-linux/glibc, not Unicode characters.
for (const { name, args, stdoutHex, sync } of [
  {
    name: "UTF-8 short options", args: ["-o", "é", "--", "-é"],
    stdoutHex: "202dc3202da9202d2d0a",
  },
  {
    name: "argument-taking UTF-8 short option", args: ["-o", "é:", "--", "-évalue"],
    stdoutHex: "202dc3202da9202776616c756527202d2d0a",
  },
  {
    name: "legacy UTF-8 short options", args: ["é", "-é"],
    stdoutHex: "202dc3202da9202d2d0a",
  },
  {
    name: "ASCII short options with Unicode values", args: ["-o", "ab:", "--", "-abé"],
    stdoutHex: "202d61202d622027c3a927202d2d0a", sync: " -a -b 'é' --",
  },
  {
    name: "Unicode long options and values", args: ["-o", "", "-l", "é:", "--", "--é=雪"],
    stdoutHex: "202d2dc3a92027e99baa27202d2d0a", sync: " --é '雪' --",
  },
]) {
  test(`getopt preserves bytes for ${name}`, async () => {
    const values = createCommandArguments(args);
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const result = await createGetoptCommand().execute({
      command: "getopt", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
      stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ exitCode: result.exitCode, stdoutHex: Buffer.concat(stdout).toString("hex"), stderr: Buffer.concat(stderr).toString() },
      { exitCode: 0, stdoutHex, stderr: "" });
    assert.equal(evalSyncGetopt(args, {}), sync);
  });
}
