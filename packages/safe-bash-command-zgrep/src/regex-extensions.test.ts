import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZgrepCommand } from "./index.js";

// Recorded GNU grep 3.11 results, forwarded by GNU zgrep (gzip 1.12), LC_ALL=C.
for (const [flags, pattern, input, stdout] of [
  ["-o", String.raw`\(a\)\1`, "aa ab\n", "aa\n"],
  ["-o", String.raw`\(a\)\1`, "ab\n", ""],
  ["-o", String.raw`\bfoo\b`, "_foo_ foo!\n", "foo\n"],
  ["-o", String.raw`\w\+`, "a_b -\n", "a_b\n"],
  ["-o", String.raw`\s\+`, "a \tb\n", " \t\n"],
  ["-o", "a^b", "a^b ab\n", "a^b\n"],
  ["-o", "a$b", "a$b ab\n", "a$b\n"],
  ["-o", "^*a", "*a\nx*a\n", "*a\n"],
  ["-o", String.raw`\(^*a$\)\|^b$`, "*a\nb\nxb\n", "*a\nb\n"],
  ["-oE", String.raw`(a|aa)\1`, "aaaa ab\n", "aaaa\n"],
  ["-oE", "[[.a.]-[.c.]]+", "abc xyz\n", "abc\n"],
  ["-oE", "[[=a=]]", "a b\n", "a\n"],
  ["-oP", "(?>a|ab)c", "abc ac\n", "ac\n"],
  ["-oP", "(?:a|ab)c", "abc ac\n", "abc\nac\n"],
  ["-oP", "(?>a*)a", "aaa\n", ""],
  ["-oP", "(a)?(?(1)b|c)", "ab c\n", "ab\nc\n"],
  ["-o", "[a-c]*", "abc xyz\n", "abc\n"],
] as const) test(`zgrep published regex extensions: ${flags} ${pattern}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const compressed = gzipSync(input);
  await writeFuseFile(fs, "/input.gz", compressed);
  const args = createCommandArguments([flags, pattern, "/input.gz"]);
  const output = { stdout: "", stderr: "" };
  const result = await createZgrepCommand().execute({
    command: "zgrep", args: args.args, argumentValues: args, cwd: "/", env: { LC_ALL: "C" }, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, ...output }, { exitCode: stdout ? 0 : 1, stdout, stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/input.gz"), new Uint8Array(compressed));
});
