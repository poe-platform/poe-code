import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgrepCommand } from "./index.js";

// Recorded GNU grep 3.11 rgrep -oP results with LC_ALL=C.
for (const [pattern, stdout, exitCode] of [
  ["(?>a|ab)c", "./nested/input:ac\n", 0],
  ["(?:a|ab)c", "./nested/input:abc\n./nested/input:ac\n", 0],
  ["(?>a*)a", "", 1],
  [String.raw`(a)\1`, "./nested/input:aa\n", 0],
  ["(?<=a|bb)c", "./nested/input:c\n./nested/input:c\n", 0],
] as const) {
  test(`rgrep recursively executes published Perl groups: ${pattern}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/nested");
    const input = new TextEncoder().encode("abc ac aa bbc\n");
    await writeFuseFile(fs, "/nested/input", input);
    const values = createCommandArguments(["-oP", pattern, "."]);
    const output = { stdout: "", stderr: "" };
    const result = await createRgrepCommand().execute({
      command: "rgrep", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" },
      fs, stdin: toByteSource(""), stdinIsDefault: true,
      stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, ...output }, { exitCode, stdout, stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/nested/input"), input);
  });
}
