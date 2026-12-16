import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGetoptCommand, evalSyncGetopt } from "./index.js";

// Recorded GNU getopt W; forwarding behavior (util-linux 2.39.3 / glibc 2.38).
for (const { name, specification, parameters, stdout, stderr = "", exitCode = 0 } of [
  { name: "separate long name", specification: "W;", parameters: ["-W", "alpha"], stdout: " --alpha --\n" },
  { name: "attached abbreviation and required value", specification: "W;", parameters: ["-Wbet", "two words"], stdout: " --beta 'two words' --\n" },
  { name: "clustered forwarding and optional value", specification: "aW;", parameters: ["-aWgamma=value", "tail"], stdout: " -a --gamma 'value' -- 'tail'\n" },
  { name: "missing forwarded name", specification: "W;", parameters: ["-W"], stdout: " --\n", stderr: "getopt: option requires an argument -- 'W'\n", exitCode: 1 },
  { name: "ordinary W flag", specification: "W", parameters: ["-W", "alpha"], stdout: " -W -- 'alpha'\n" },
]) {
  test(`getopt ${name}`, async () => {
    const args = ["-o", specification, "-l", "alpha,beta:,gamma::", "--", ...parameters];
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
    assert.equal(evalSyncGetopt(args, {}), specification.includes("W;") ? undefined : stdout.slice(0, -1));
  });
}
