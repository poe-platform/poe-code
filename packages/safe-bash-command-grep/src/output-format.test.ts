import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";
import { alias } from "./aliases.js";
import cases from "./output-format-cases.json" with { type: "json" };

// Output bytes and statuses recorded from GNU grep 3.11 -E, LC_ALL=C,
// with the default palette. Tests never invoke a native reference command.
for (const fixture of cases) test(`egrep output: ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new TextEncoder().encode(fixture.stdin);
  if (fixture.file) await writeFuseFile(fs, "/input", bytes);
  const values = createCommandArguments([...fixture.args, ...(fixture.file ? ["input"] : [])]);
  let stdout = "", stderr = "";
  const result = await alias("egrep", createGrepCommand()).execute({
    command: "egrep", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" }, fs,
    stdin: toByteSource(fixture.file ? "" : fixture.stdin),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, {
    exitCode: fixture.exitCode, stdout: fixture.stdout, stderr: fixture.stderr,
  });
  if (fixture.file) assert.deepEqual(await readFuseFile(fs, "/input"), bytes);
});
