import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./saved-value-cases.json" with {type: "json"};

// Recorded with Mike yq 4.54.3. Alias targets remain live even inside saved values.
for (const item of cases) test(`yq saved values: ${item.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(item.args), cwd: "/", env: {}, fs,
      stdin: toByteSource(item.input), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [item.code, item.stdout, item.stderr]);
  } finally { await fs.destroy(); }
});

test("yq charges saved trees to the node budget", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const expression of ["0", ". as $a | . as $b | . as $c | . as $d | 0"]) {
      let stdout = "", stderr = "";
      const result = await createYqCommand({limits: {maxNodes: 350}}).execute({
        command: "yq", ...createCommandArguments([expression]), cwd: "/", env: {}, fs,
        stdin: toByteSource(JSON.stringify(Array(100).fill(1))), signal: new AbortController().signal,
        stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
      });
      assert.deepEqual([result.exitCode, stdout, stderr], expression === "0"
        ? [0, "0\n", ""] : [1, "", "Error: yq limit exceeded: maxNodes\n"]);
    }
  } finally { await fs.destroy(); }
});
