import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file includes FLAC stream metadata from the published MIME engine", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input", Buffer.from("664c6143000000220480048000000e00000e02b110f000000080348a9791dc41b89796ec3808b5b5262f", "hex"));
    const output: Uint8Array[] = [];
    const result = await createFileCommand().execute({
      command: "file", args: ["-b", "/input"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { output.push(bytes.slice()); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(output).toString(), "FLAC audio bitstream data, 16 bit, mono, 11.025 kHz, 128 samples\n");
  } finally { await fs.destroy(); }
});
