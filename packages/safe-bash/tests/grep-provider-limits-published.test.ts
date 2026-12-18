import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createBoundedRegexProvider } from "safe-bash-regex-engine/execution/bounded-provider";
import { createGrepCommand } from "../src/commands/grep/index.js";

test("bundled grep enforces the selected regex provider's input quota", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createGrepCommand({ regexExecutor: createBoundedRegexProvider({ maxInputBytes: 1 }) }).execute({
      command: "grep", args: ["aa"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource("aa\n"),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 2);
    assert.equal(stdout, "");
    assert.ok(stderr.includes("input byte limit exceeded"), stderr);
  } finally { await fs.destroy(); }
});
