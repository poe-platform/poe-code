import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createExprCommand } from "./index.js";

// Recorded GNU expr output/status; the full syntax matrix belongs to the engine.
test("expr supports GNU BRE extensions through its published engine", async context => {
  const fs = createMemoryFuseFileSystem();
  context.after(() => fs.destroy());
  for (const [subject, pattern, output, exitCode] of [
    ["abc_9!", "\\w*", "5", 0],
    ["é!", "\\bé\\b", "1", 0],
    ["abx", "\\`ab\\'", "0", 1],
    ["aa", "\\(a*\\)*\\1", "a", 0],
    ["aaa", "\\(a*\\)*\\1", "", 1],
    ["aaa", "a\\{,2\\}", "2", 0],
    ["aa", "a**", "2", 0],
    ["?", "\\?", "1", 0],
    ["aa", "\\(a\\)\\1", "a", 0],
  ] as const) {
    const values = createCommandArguments(["match", subject, pattern]);
    let stdout = "", stderr = "";
    const result = await createExprCommand().execute({
      command: "expr", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C.UTF-8" },
      fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [exitCode, output + "\n", ""], pattern);
  }
});
