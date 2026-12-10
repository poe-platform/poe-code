import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";

for (const [expression, evaluated, all] of [
  ["false and (1 + {})", "false\nfalse\n", "false\nfalse\n"],
  ["true or (1 + {})", "true\ntrue\n", "true\ntrue\n"],
  ["false and true", "false\nfalse\n", "false\nfalse\n"],
  ["true or false", "true\ntrue\n", "true\ntrue\n"],
  [". and (true,false)", "false\ntrue\nfalse\n", "false\ntrue\ntrue\nfalse\nfalse\n"],
  [". or (true,false)", "true\nfalse\ntrue\n", "true\ntrue\nfalse\nfalse\ntrue\n"],
  ["(. and true) | documentIndex", "0\n0\n", "0\n0\n0\n"],
  ["(. or false) | filename", '""\n""\n', '""\n""\n""\n'],
  ["$missing and (1 + {})", "false\nfalse\n", "false\n"],
  ["$missing or $missing", "false\nfalse\n", "false\n"],
] as const) for (const mode of ["eval", "eval-all"]) test(`yq ${mode} short-circuits ${expression}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.yaml", new TextEncoder().encode("false\n---\ntrue\n"));
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments([mode, "-ojson", "-I0", expression, "/input.yaml"]), cwd: "/", env: {},
    fs: fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual({code: result.exitCode, stdout, stderr}, {code: 0, stdout: mode === "eval" ? evaluated : all, stderr: ""});
});
