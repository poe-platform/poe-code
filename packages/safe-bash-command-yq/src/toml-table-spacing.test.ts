import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import cases from "./toml-table-spacing-cases.json" with { type: "json" };

// The first-table output was recorded from Mike Farah yq 4.53.3 and 4.54.3.
for (const item of cases) test(`TOML table spacing: ${item.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(["-o=toml", "."]),
      cwd: "/", env: {}, fs, stdin: toByteSource(item.input), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.deepEqual([result.exitCode, Buffer.concat(stdout).toString(), Buffer.concat(stderr).toString()], [0, item.stdout, ""]);
  } finally { await fs.destroy(); }
});
