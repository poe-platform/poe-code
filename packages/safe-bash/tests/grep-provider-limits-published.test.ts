import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createBoundedRegexProvider } from "safe-bash-regex-engine/execution/bounded-provider";
import { createGrepCommand } from "../src/commands/grep/index.js";

for (const [args, input, limits, diagnostic] of [
  [["aa"], "aa\n", { maxInputBytes: 1 }, "input byte limit exceeded"],
  [["-P", "a(?=b)"], "ab\n", { maxInputBytes: 1 }, "input byte limit exceeded"],
  [["-P", "a(?=b)"], "ab\n", { maxWork: 1 }, "work"],
  [["-P", "a(?=b)"], "ab\n", { maxInputBytes: 2, maxWork: 10000 }, ""],
] as const) test(`bundled grep ${args.join(" ")} enforces ${JSON.stringify(limits)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createGrepCommand({ regexExecutor: createBoundedRegexProvider(limits) }).execute({
      command: "grep", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, diagnostic ? 2 : 0);
    assert.equal(stdout, diagnostic ? "" : input);
    if (diagnostic) assert.ok(stderr.includes(diagnostic), stderr);
    else assert.equal(stderr, "");
  } finally { await fs.destroy(); }
});
