import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createEgrepCommand } from "./index.js";

// GNU grep 3.11 -E, LC_ALL=C; exercise the published grep dependency.
for (const [args, stdout, exitCode] of [
  [["--color=always", "a[0-9]"], "\x1b[01;31m\x1b[Ka1\x1b[m\x1b[K\r\n", 0],
  [["-nT", "a[0-9]"], "                  1:\ta1\r\n", 0],
  [["-U", "a[0-9]"], "a1\r\n", 0],
  [["--color=always", "z[0-9]"], "", 1],
] as const) test(`standalone egrep output ${args.join(" ")}`, async () => {
  const values = createCommandArguments([...args]);
  let actual = "", stderr = "";
  const result = await createEgrepCommand().execute({
    command: "egrep", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource("a1\r\n"),
    stdout: { async write(bytes) { actual += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout: actual, stderr }, { exitCode, stdout, stderr: "" });
});
