import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file recognizes an extensionless DDS image with bounded inspection", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sample", Uint8Array.of(0x44, 0x44, 0x53, 0x20, 124, 0, 0, 0));
    for (const [args, expected] of [
      [[], "Microsoft DirectDraw Surface (DDS)\n"], [["--mime-type"], "application/octet-stream\n"],
    ] as const) {
      const output: Uint8Array[] = [];
      const result = await createFileCommand({ limits: { maxSniffBytes: 8 } }).execute({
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
