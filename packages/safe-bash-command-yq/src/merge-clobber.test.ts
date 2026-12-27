import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import fixtures from "./merge-clobber-cases.json" with { type: "json" };

// Recorded from Mike Farah yq 4.53.3; tests never invoke a native executable.
for (const fixture of fixtures) for (const item of fixture.cases) {
  test(`yq merge clobber: ${item.expression} on ${fixture.input.split("\n")[0]}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "", live = 0;
    try {
      const result = await createYqCommand().execute({
        command: "yq", ...createCommandArguments([item.expression, "-"]),
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: toByteSource(fixture.input),
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(live, 0);
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: item.stdout, stderr: "" });
    } finally { await fs.destroy(); }
  });
}
