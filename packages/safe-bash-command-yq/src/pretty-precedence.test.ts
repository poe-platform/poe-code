import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

import cases from "./pretty-precedence-cases.json" with { type: "json" };

// Byte expectations verified against Mike yq 4.53.3.
for (const { args, input, stdout: expected } of cases) {
  test(`yq pretty precedence: ${args.join(" ")} on ${input}`, async () => {
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(args), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, ""]);
  });
}
