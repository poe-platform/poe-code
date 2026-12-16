import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createFgrepCommand } from "./index.js";

// GNU fixed-string matching in the C locale compares pattern-file bytes literally.
for (const pattern of ["00", "ff", "c3", "c3a9", "61"]) {
  for (const match of [true, false]) test(`fgrep raw pattern ${pattern}, match=${match}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const patternBytes = Buffer.from(pattern + "0a", "hex");
    const input = Buffer.from(match ? "78" + pattern + "790a" : "780a", "hex");
    await writeFuseFile(fs, "/patterns", patternBytes);
    await writeFuseFile(fs, "/input", input);
    const values = createCommandArguments(["-aob", "-f", "/patterns", "/input"]);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createFgrepCommand().execute({
      command: "fgrep", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" },
      fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.deepEqual({ code: result.exitCode, stdout: Buffer.concat(stdout).toString("hex"), stderr: Buffer.concat(stderr).toString("hex") },
      { code: match ? 0 : 1, stdout: match ? "313a" + pattern + "0a" : "", stderr: "" });
  });
}
