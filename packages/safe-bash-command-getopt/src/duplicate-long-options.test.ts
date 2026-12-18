import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGetoptCommand, evalSyncGetopt } from "./index.js";

// Recorded util-linux 2.39.3 / glibc 2.38 results: each declaration is distinct.
for (const { name, declarations, parameters, stdout, stderr = "", exitCode = 0, sync } of [
  {
    name: "duplicate abbreviation",
    declarations: ["-l", "alpha,alpha"], parameters: ["--al"],
    stdout: " --\n", exitCode: 1,
    stderr: "getopt: option '--al' is ambiguous; possibilities: '--alpha' '--alpha'\n",
  },
  {
    name: "duplicate across schema arguments",
    declarations: ["-l", "alpha", "-l", "alpha"], parameters: ["--al"],
    stdout: " --\n", exitCode: 1,
    stderr: "getopt: option '--al' is ambiguous; possibilities: '--alpha' '--alpha'\n",
  },
  {
    name: "exact first declaration takes no argument",
    declarations: ["-l", "alpha,alpha:"], parameters: ["--alpha", "value"],
    stdout: " --alpha -- 'value'\n",
  },
  {
    name: "exact first declaration requires an argument",
    declarations: ["-l", "alpha:,alpha"], parameters: ["--alpha", "value"],
    stdout: " --alpha 'value' --\n",
  },
  {
    name: "single declaration abbreviation",
    declarations: ["-l", "alpha"], parameters: ["--al"],
    stdout: " --alpha --\n", sync: " --alpha --",
  },
]) {
  test(`getopt ${name}`, async () => {
    const args = ["-o", "", ...declarations, "--", ...parameters];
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
