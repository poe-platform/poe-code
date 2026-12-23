import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand, evalSyncFile } from "../src/commands/file/index.js";

test("bundled file reports Windows BMP header metadata through both execution paths", async () => {
  const bytes = Buffer.from("424db6010000000000003600000028000000100000000800000001001800000000008001000000000000000000000000000000000000" + "208040".repeat(128), "hex");
  const expected = "PC bitmap, Windows 3.x format, 16 x 8 x 24, image size 384, cbSize 438, bits offset 54\n";
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.bin", bytes);
    const output: Uint8Array[] = [];
    const args = ["-b", "/input.bin"];
    const result = await createFileCommand().execute({
      command: "file", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(chunk) { output.push(chunk.slice()); } },
      stderr: { async write(chunk) { assert.fail(new TextDecoder().decode(chunk)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(output).toString(), expected);
    assert.equal(evalSyncFile(undefined, args, () => bytes, () => "file"), expected);
  } finally { await fs.destroy(); }
});
