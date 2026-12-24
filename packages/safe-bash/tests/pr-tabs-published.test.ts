import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createPrCommand } from "../src/commands/pr/index.js";

test("bundled pr preserves tabs when merging virtual files", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/one", new TextEncoder().encode("a\tb\tc\n"));
    await writeFuseFile(fs, "/two", new TextEncoder().encode("m\tn\to\n"));
    const values = createCommandArguments(["-m", "-s", "-t", "one", "two"]);
    let stdout = "", stderr = "";
    const result = await createPrCommand().execute({
      command: "pr", args: values.args, argumentValues: values, cwd: "/",
      env: { LC_ALL: "C", TZ: "UTC0" }, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
      exitCode: 0, stdout: "a\tb\tc\tm\tn\to\n", stderr: "",
    });
  } finally {
    await fs.destroy();
  }
});
