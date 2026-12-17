import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";
import cases from "./color-cases.json" with { type: "json" };

// Recorded GNU grep 3.11 output with LC_ALL=C; no native commands run in tests.
for (const fixture of cases) test(`grep GREP_COLORS: ${fixture.name}`, async () => {
  let stdout = "", stderr = "";
  const result = await createGrepCommand().execute({
    command: "grep", args: fixture.args, cwd: "/",
    env: { LC_ALL: "C", GREP_COLORS: fixture.colors },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(fixture.stdin),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, {
    exitCode: fixture.exitCode, stdout: fixture.stdout, stderr: fixture.stderr,
  });
});
