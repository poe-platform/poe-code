import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";
import { alias } from "./aliases.js";

for (const fixture of [
  { name: "set variable", env: { POSIXLY_CORRECT: "1" }, args: ["-e", "a", "/a", "-n"], stdout: "/a:alpha\n/a:beta\n-n:a\n" },
  { name: "empty variable", env: { POSIXLY_CORRECT: "" }, args: ["-e", "a", "/a", "-n"], stdout: "/a:alpha\n/a:beta\n-n:a\n" },
  { name: "absent variable", env: {}, args: ["-e", "a", "/a", "-n"], stdout: "1:alpha\n2:beta\n" },
  { name: "numeric filename", env: { POSIXLY_CORRECT: "1" }, args: ["-e", "a", "/a", "-2"], stdout: "/a:alpha\n/a:beta\n-2:a\n" },
  { name: "numeric option without variable", env: {}, args: ["-e", "a", "/a", "-2"], stdout: "alpha\nbeta\nALPHA\n" },
  { name: "positional pattern ends options", env: { POSIXLY_CORRECT: "1" }, args: ["a", "-n"], stdout: "a\n" },
  { name: "long option value precedes numeric context", env: { POSIXLY_CORRECT: "1" }, args: ["--regexp", "alpha", "-2", "/a"], stdout: "alpha\nbeta\nALPHA\n" },
  { name: "abbreviated option value precedes numeric context", env: { POSIXLY_CORRECT: "1" }, args: ["--reg", "alpha", "-2", "/a"], stdout: "alpha\nbeta\nALPHA\n" },
  { name: "clustered option value precedes numeric context", env: { POSIXLY_CORRECT: "1" }, args: ["-he", "alpha", "-2", "/a"], stdout: "alpha\nbeta\nALPHA\n" },
  { name: "explicit option terminator", env: { POSIXLY_CORRECT: "1" }, args: ["-e", "a", "--", "-2"], stdout: "a\n" },
  { name: "egrep inherits operand ordering", env: { POSIXLY_CORRECT: "1" }, args: ["a", "-2"], stdout: "a\n", alias: true },
]) test(`grep POSIX operands: ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [path, text] of [["/a", "alpha\nbeta\nALPHA\n"], ["/-n", "a\n"], ["/-2", "a\n"]] as const) {
    await writeFuseFile(fs, path, new TextEncoder().encode(text));
  }
  const values = createCommandArguments(fixture.args);
  const grep = createGrepCommand();
  const command = fixture.alias ? alias("egrep", grep) : grep;
  let stdout = "", stderr = "";
  let stdinReads = 0;
  const result = await command.execute({
    command: command.name, args: values.args, argumentValues: values, fs, cwd: "/", env: fixture.env,
    stdin: { async *[Symbol.asyncIterator]() { stdinReads++; yield new TextEncoder().encode("unexpected stdin\n"); } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr, stdinReads }, {
    exitCode: 0, stdout: fixture.stdout, stderr: "", stdinReads: 0,
  });
});
