import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

// Recorded ripgrep results, exercised through the pinned published search engine.
for (const [pattern, input, expected] of [
  [String.raw`\p{Lu}+`, "AB ab É é\n", "AB\nÉ\n"],
  [String.raw`\p{Ll}+`, "AB ab É é\n", "ab\né\n"],
  [String.raw`\p{Uppercase}+`, "AB ab É é\n", "AB\nÉ\n"],
  ["[[:upper:]]+", "AB ab É é\n", "AB\n"],
  ["[[:lower:]]+", "AB ab É é\n", "ab\n"],
  [String.raw`x\p{Lu}+`, "xAB xab XAB Xab\n", "xAB\nxab\nXAB\nXab\n"],
  [String.raw`X\p{Lu}+`, "xAB xab XAB Xab\n", "XAB\n"],
  [String.raw`(?i)\p{Lu}+`, "AB ab\n", "AB\nab\n"],
  [String.raw`(?-i)\p{Lu}+`, "AB ab\n", "AB\n"],
] as const) {
  for (const textFlags of [[], ["--text"]]) {
    test(`rg smart case requires a literal: ${pattern} ${textFlags.join(" ")}`, async () => {
      const values = createCommandArguments([...textFlags, "-S", "-o", pattern, "-"]);
      let stdout = "", stderr = "";
      const result = await createRgCommand().execute({
        command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(stdout, expected);
    });
  }
}
