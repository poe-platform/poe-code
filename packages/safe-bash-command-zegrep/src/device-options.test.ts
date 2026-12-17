import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZegrepCommand } from "./index.js";

for (const [pattern, stdout, exitCode] of [["hit|HIT", "hit\nHIT\n", 0], ["absent|missing", "", 1]] as const) {
  test(`zegrep forwards device options and preserves POSIX filenames: ${pattern}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = gzipSync("hit\nmiss\nHIT\n");
    await writeFuseFile(fs, "/--help", bytes);
    const args = createCommandArguments(["-D", "read", pattern, "--help"]);
    let output = "", stderr = "";
    const result = await createZegrepCommand().execute({
      command: "zegrep", args: args.args, argumentValues: args, fs, cwd: "/", env: { POSIXLY_CORRECT: "" },
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout: output, stderr }, { exitCode, stdout, stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/--help"), new Uint8Array(bytes));
  });
}
