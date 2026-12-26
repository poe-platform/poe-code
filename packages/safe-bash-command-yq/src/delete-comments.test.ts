import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import cases from "./delete-comments-cases.json" with { type: "json" };

// Recorded with Mike yq 4.54.3. Existing blank-line formatting differences are separate
// from comment ownership, so compare nonblank lines for those controls.
for (const item of cases) for (const inplace of [false, true]) {
  test(`yq del comments: ${item.name}, ${inplace ? "in place" : "stdout"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    if (inplace) await writeFuseFile(fs, "/input.yaml", new TextEncoder().encode(item.input));
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: toByteSource(inplace ? "" : item.input),
      ...createCommandArguments(inplace ? ["-i", item.expression, "/input.yaml"] : [item.expression, "-"]),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stderr, "");
    if (inplace) assert.equal(stdout, "");
    const output = inplace ? new TextDecoder().decode(await readFuseFile(fs, "/input.yaml")) : stdout;
    if (item.ignoreBlankLines) {
      assert.deepEqual(output.split("\n").filter(Boolean), item.expected.split("\n").filter(Boolean));
    } else assert.equal(output, item.expected);
  });
}
