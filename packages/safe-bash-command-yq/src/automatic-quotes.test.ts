import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./automatic-quotes-cases.json" with {type: "json"};

// Captured from Mike yq 4.53.3; check both presentation bytes and reparsed values.
for (const c of cases) test(`yq automatic quotes: ${c.args.join(" ")} ${c.input.split("\n")[0]}`, async () => {
  let input = c.input;
  const runs: {args: string[]; expected: (string | number)[]}[] = [
    {args: c.args, expected: c.expected},
    {args: ["-ojson", "-I0", "."], expected: [0, c.json, ""]},
  ];
  for (const {args, expected} of runs) {
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(input), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], expected);
    input = stdout;
  }
});
