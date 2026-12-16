import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";
import { alias } from "./aliases.js";

// GNU grep -E, C.UTF-8: output and status are recorded, never run a host command.
for (const [args, input, expected] of [
  [["-i", "é"], "É\né\nÀ\n", "É\né\n"],
  [["[é]"], "É\né\nÀ\n", "é\n"],
  [["-bo", "[é]"], "😀éé\n", "4:é\n6:é\n"],
  [["-w", "a"], "éa\naé\na\n", "a\n"],
  [["-o", "[[:alpha:]]+"], "é😀az\n", "é\naz\n"],
  [["-i", "σ"], "Σ\nσ\nς\n", "Σ\nσ\nς\n"],
  [["-i", "é"], "À\n", ""],
  [["-i", "ascii"], "ASCII\nother\n", "ASCII\n"],
] as const) test(`public egrep C.UTF-8: ${args.join(" ")}`, async () => {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await alias("egrep", createGrepCommand()).execute({
    command: "egrep", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C.UTF-8" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: expected ? 0 : 1, stdout: expected, stderr: "" });
});

for (const [env, expected] of [
  [{ LC_ALL: "C", LC_CTYPE: "C.UTF-8", LANG: "C.UTF-8" }, "éa\na\n"],
  [{ LC_ALL: "POSIX", LANG: "C.UTF-8" }, "éa\na\n"],
  [{ LC_ALL: "", LC_CTYPE: "C.UTF-8", LANG: "C" }, "a\n"],
  [{ LANG: "C.utf8" }, "a\n"],
  [{}, "a\n"],
] as const) test(`grep word membership honors locale precedence ${JSON.stringify(env)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createGrepCommand().execute({
    command: "grep", args: ["-w", "a"], cwd: "/", env,
    fs: createMemoryFuseFileSystem(), stdin: toByteSource("éa\na\n"),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
});
