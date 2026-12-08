import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./comparison-metadata-cases.json" with {type: "json"};

// Captured from Mike yq 4.54.3, including document separators and field paths.
for (const c of cases) test(`yq comparison metadata: ${c.name}`, async () => {
  const fs = createMemoryFileSystem();
  for (const [path, content] of Object.entries(c.files)) {
    await fs.writeFile(`/${path}`, new TextEncoder().encode(content));
  }
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(c.args), cwd: "/", env: {}, fs: fs.fuse!,
    stdin: toByteSource(c.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], c.expected);
});
