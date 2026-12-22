import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDocxCommand } from "../src/commands/docx/index.js";

test("bundled docx replaces Word97 Unicode text without altering the source", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-word97.doc", import.meta.url)));
  try {
    await writeFuseFile(fs, "/source.doc", input);
    let stderr = "";
    const result = await createDocxCommand().execute({ command: "docx", cwd: "/", env: {}, fs,
      ...createCommandArguments(["text", "replace", "/source.doc", "--find", "Beta", "--with", "Βήτα — café 🚀", "--first", "-o", "/edited.doc"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/source.doc"), input);
    const output = await readFuseFile(fs, "/edited.doc");
    assert.deepEqual(output.subarray(0, 8), input.subarray(0, 8));
    assert.ok(new TextDecoder("utf-16le").decode(output).includes("Βήτα — café 🚀"));
  } finally { await fs.destroy(); }
});
