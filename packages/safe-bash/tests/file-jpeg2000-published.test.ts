import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file distinguishes extensionless JP2 containers and JPEG 2000 codestreams", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [hex, description, mime] of [
      ["0000000c6a5020200d0a870a00000014667479706a703220000000006a703220", "JPEG 2000 Part 1 (JP2)", "image/jp2"],
      ["ff4fff510029000000000001000000010000000000000000000000010000000100000000000000000001070101", "JPEG 2000 codestream", "image/x-jp2-codestream"],
    ] as const) {
      await writeFuseFile(fs, "/sample", Buffer.from(hex, "hex"));
      for (const [args, expected] of [[[], description], [["--mime-type"], mime]] as const) {
        const output: string[] = [];
        const result = await createFileCommand().execute({
          command: "file", args: ["-b", ...args, "/sample"], cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin: toByteSource(""),
          stdout: { async write(bytes) { output.push(new TextDecoder().decode(bytes)); } },
          stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
        });
        assert.equal(result.exitCode, 0);
        assert.equal(output.join(""), expected + "\n");
      }
    }
  } finally { await fs.destroy(); }
});
