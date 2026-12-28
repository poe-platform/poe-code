import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";

// Recorded GNU grep 3.11 output in the C locale.
for (const [flags, pattern, stdout] of [
  ["-Po", "a|ab", "a\na\na\n"],
  ["-Po", "(a|ab)", "a\na\na\n"],
  ["-Po", "(?:a|ab)", "a\na\na\n"],
  ["-Po", "a(b|bc)", "ab\nab\n"],
  ["-Po", "x|a|ab", "a\na\na\n"],
  ["-Po", "ab|a", "ab\nab\na\n"],
  ["-Po", "(?:a|ab)c", "abc\n"],
  ["-Pio", "a|ab", "a\na\na\n"],
  ["-Po", "(?=a)(a|ab)", "a\na\na\n"],
  ["-Eo", "a|ab", "ab\nab\na\n"],
  ["-P", "a|ab", "\x1b[01;31m\x1b[Ka\x1b[m\x1b[Kbc \x1b[01;31m\x1b[Ka\x1b[m\x1b[Kb \x1b[01;31m\x1b[Ka\x1b[m\x1b[K\n"],
  ["-E", "a|ab", "\x1b[01;31m\x1b[Kab\x1b[m\x1b[Kc \x1b[01;31m\x1b[Kab\x1b[m\x1b[K \x1b[01;31m\x1b[Ka\x1b[m\x1b[K\n"],
] as const) {
  test(`grep ${flags} preserves alternative priority: ${pattern}`, async () => {
    const values = createCommandArguments([flags, ...(flags.includes("o") ? [] : ["--color=always"]), pattern]);
    const output = { stdout: "", stderr: "" };
    const result = await createGrepCommand().execute({
      command: "grep", args: values.args, argumentValues: values, cwd: "/work", env: { LC_ALL: "C" },
      fs: createMemoryFuseFileSystem(), stdin: toByteSource("abc ab a\n"),
      stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, ...output }, { exitCode: 0, stdout, stderr: "" });
  });
}
