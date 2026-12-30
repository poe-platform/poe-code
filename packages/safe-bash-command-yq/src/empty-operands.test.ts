import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./empty-operands-cases.json" with {type: "json"};

// Recorded Mike yq 4.53.3/4.54.3 consensus; stdin, fallback and YAML output
// cases recorded with 4.54.3.
// Native executables are not needed in CI.
for (const item of cases) test(`yq empty operands: ${item.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", live = 0;
  try {
    for (const [path, content] of Object.entries(item.files)) {
      await writeFuseFile(fs, `/${path}`, new TextEncoder().encode(content));
    }
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(item.args),
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(item.stdin),
      memoryBudget: {reserve(bytes) {live += bytes; return () => {live -= bytes;};}},
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual({stdout, stderr, exitCode: result.exitCode}, item.expected);
    for (const [path, content] of Object.entries(item.files)) {
      assert.deepEqual(await readFuseFile(fs, `/${path}`), new TextEncoder().encode(content));
    }
    assert.equal(live, 0);
  } finally {await fs.destroy();}
});
