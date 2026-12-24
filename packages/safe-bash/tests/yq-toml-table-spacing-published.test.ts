import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "../src/commands/yq/index.js";

test("bundled yq starts TOML at the first table and separates later tables", async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(["-o=toml", "."]),
      cwd: "/", env: {}, fs, stdin: toByteSource("x: {a: 1}\ny: {b: 2}\n"), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.deepEqual([result.exitCode, Buffer.concat(stdout).toString(), Buffer.concat(stderr).toString()], [0, "[x]\na = 1\n\n[y]\nb = 2\n", ""]);
  } finally { await fs.destroy(); }
});
