import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGrepCommands } from "./index.js";

// GNU grep: the first include/exclude rule sets the unmatched-file default;
// the last matching rule determines whether a matching file is searched.
for (const [filters, file, included] of [
  [["--exclude=*.log", "--include=*.txt"], "notes.md", true],
  [["--include=*.txt", "--exclude=*.log"], "notes.md", false],
  [["--exclude=*.log", "--include=*.txt"], "notes.txt", true],
  [["--exclude=*.log", "--include=*.txt"], "notes.log", false],
  [["--exclude=*", "--include=*.txt"], "notes.txt", true],
  [["--include=*.txt", "--exclude=*"], "notes.txt", false],
  [[], "notes.md", true],
] as const) {
  test(`grep file filters ${filters.join(" ")} ${file}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, `/${file}`, new TextEncoder().encode("needle\n"));
    const values = createCommandArguments([...filters, "needle", file]);
    let stdout = "", stderr = "";
    const result = await createGrepCommands()[0]!.execute({
      command: "grep", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), stdinIsDefault: true,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout, stderr }, {
      exitCode: included ? 0 : 1, stdout: included ? "needle\n" : "", stderr: "",
    });
  });
}
