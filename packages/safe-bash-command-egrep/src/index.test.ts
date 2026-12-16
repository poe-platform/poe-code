import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createEgrepCommand } from "./index.js";

test("egrep help works through the standalone portable factory", async () => {
 const values = createCommandArguments(["--help"]);
 let output = "";
 const result = await createEgrepCommand().execute({
  command: "egrep", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
  stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 0, output);
 assert.ok(output.length > 0);
});

test("egrep's public factory uses C.UTF-8 folding and bracket members", async () => {
  let stdout = "", stderr = "";
  const result = await createEgrepCommand().execute({
    command: "egrep", args: ["-iob", "[é]"], cwd: "/", env: { LC_ALL: "C.UTF-8" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource("ÉéÀ\n"),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "0:É\n2:é\n", stderr: "" });
});
