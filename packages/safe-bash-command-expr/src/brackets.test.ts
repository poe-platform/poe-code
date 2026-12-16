import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createExprCommand } from "./index.js";

// Recorded GNU expr results in en_US.utf8: scalar counts or the first captured string.
test("expr evaluates POSIX brackets and Unicode classes through its published engine", async context => {
  const fs = createMemoryFuseFileSystem();
  context.after(() => fs.destroy());
  for (const [args, output, exitCode] of [
    [["a", ":", "[[.a.]]"], "1", 0],
    [["a", ":", "[[=a=]]"], "1", 0],
    [["ê", ":", "[é-ê]"], "1", 0],
    [["é", ":", "[[:alpha:]]"], "1", 0],
    [["é", ":", "\\([[:alpha:]]\\)"], "é", 0],
    [["aé", ":", "[[:alpha:]]"], "1", 0],
    [["ë", ":", "[é-ê]"], "0", 1],
    [["1", ":", "[[:alpha:]]"], "0", 1],
    [["b", ":", "[a-z]"], "1", 0],
  ] as const) {
    const values = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await createExprCommand().execute({
      command: "expr", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "en_US.utf8" },
      fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [exitCode, output + "\n", ""], args.join(" "));
  }
});
