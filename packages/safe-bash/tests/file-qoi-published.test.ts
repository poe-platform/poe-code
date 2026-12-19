import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file identifies extensionless QOI content", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sample", Buffer.from("716f6966000000100000000c0300", "hex"));
    for (const [args, expected] of [
      [[], "qoif\n"], [["--mime-type"], "image/x-qoi\n"],
    ] as const) {
      const output: Uint8Array[] = [];
      const result = await createFileCommand().execute({
        command: "file", args: ["-b", ...args, "/sample"], cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { output.push(bytes.slice()); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(output).toString(), expected);
    }
  } finally { await fs.destroy(); }
});
