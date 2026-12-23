import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file describes baseline JPEG through its published dependencies", async () => {
  // FFmpeg 7.0.2 fixture; description recorded with file/libmagic 5.45.
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.bin", Buffer.from("ffd8fffe000f4c61766336312e332e31303000ffdb0043000804040404040505050505050606060606060606060606060607070708080807070706060707080808080909090808080809090a0a0a0c0c0b0b0e0e0e111114ffc4004d000101000000000000000000000000000000050101010100000000000000000000000000000506100100000000000000000000000000000000110100000000000000000000000000000000ffc00011080008001003011200021200031200ffda000c03010002110311003f0082334238000fffd9", "hex"));
    const output: Uint8Array[] = [];
    const result = await createFileCommand().execute({
      command: "file", args: ["-b", "/input.bin"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { output.push(bytes.slice()); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(output).toString(), "JPEG image data, baseline, precision 8, 16x8, components 3\n");
  } finally { await fs.destroy(); }
});
