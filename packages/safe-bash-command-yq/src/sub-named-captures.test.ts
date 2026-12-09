import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import cases from "./sub-named-capture-cases.json" with { type: "json" };

// Captured from native Mike Farah yq 4.54.3; Go capture names may repeat.
for (const item of cases) test(`yq sub capture names: ${item.name}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(["-o=json", "-I=0", item.expression]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual([result.exitCode, stdout], [item.exitCode, item.stdout], stderr);
  assert.equal(stderr.startsWith("Error: "), item.exitCode !== 0);
});
