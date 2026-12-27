import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import cases from "./key-line-comment-cases.json" with { type: "json" };

// Expected output recorded with Mike yq 4.53.3; native executables are not used in tests.
for (const item of cases) for (const file of [false, true]) {
  test(`yq key line comment: ${item.name}, ${file ? "file" : "stdin"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    if (file) await writeFuseFile(fs, "/input.yaml", new TextEncoder().encode(item.input));
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: toByteSource(file ? "" : item.input),
      ...createCommandArguments([item.expression, file ? "/input.yaml" : "-"]),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, item.expected, ""]);
    if (file) assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.yaml")), item.input);
  });
}
