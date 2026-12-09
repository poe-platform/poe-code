import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./to-number-float-cases.json" with {type: "json"};

for (const c of cases) test(`yq float conversion: ${c.args.join(" ")} ${c.input.split("\n")[0]}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(c.args), cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(c.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [c.exitCode, c.stdout, c.stderr]);
});
