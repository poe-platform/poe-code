import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file identifies extensionless Photoshop content", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sample", Buffer.from("38425053000200000000000000030000000c0000001000080003", "hex"));
    const output: string[] = [];
    const result = await createFileCommand().execute({
      command: "file", args: ["-b", "--mime-type", "/sample"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { output.push(new TextDecoder().decode(bytes)); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(output.join(""), "image/vnd.adobe.photoshop\n");
  } finally { await fs.destroy(); }
});
