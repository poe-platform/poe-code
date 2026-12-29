import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import cases from "./merge-key-comment-cases.json" with { type: "json" };

// Recorded from Mike Farah yq 4.53.3; tests never invoke a native executable.
for (const item of cases) {
  test(`yq merge key comments: ${item.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "", live = 0;
    try {
      const result = await createYqCommand().execute({
        command: "yq", ...createCommandArguments(item.args),
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: toByteSource(item.input),
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(live, 0);
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: item.stdout, stderr: "" });
    } finally { await fs.destroy(); }
  });
}
