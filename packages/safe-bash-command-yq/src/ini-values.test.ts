import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import cases from "./ini-values-cases.json" with { type: "json" };

// Output and file contents recorded from Mike Farah yq 4.54.3.
for (const item of cases) test(`INI values: ${item.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    for (const [name, content] of Object.entries(item.files)) await writeFuseFile(fs, `/${name}`, new TextEncoder().encode(content));
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(item.args),
      cwd: "/", env: {}, fs, stdin: toByteSource(item.input), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.deepEqual([result.exitCode, Buffer.concat(stdout).toString(), Buffer.concat(stderr).toString()], [0, item.stdout, ""]);
    for (const [name, content] of Object.entries(item.outputFiles)) assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/${name}`)), content);
  } finally { await fs.destroy(); }
});
