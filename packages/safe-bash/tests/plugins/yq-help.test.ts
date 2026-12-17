import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "../../src/index.js";
import { createYqCommand } from "../../src/commands/yq/index.js";

test("bundled yq help describes the supported command profile", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(["--help"]),
      cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stderr, "");
    assert.ok(stdout.includes("bounded Mike Farah"));
    assert.ok(stdout.includes("--no-colors"));
    assert.ok(!stdout.includes("--colors"));
    assert.ok(!stdout.includes("--csv-separator"));
    assert.ok(!stdout.includes("--security-enable-system-operator"));
  } finally { await fs.destroy(); }
});
