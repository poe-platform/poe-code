import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file identifies AVIF sequences from extensionless files and stdin", async () => {
  const bytes = Buffer.from("00000018667479706176697300000000617669736d696631", "hex");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sample", bytes);
    for (const input of ["/sample", "-"]) {
      for (const [args, expected] of [
        [["-b"], "ISO Media, AVIF Image Sequence\n"],
        [["-b", "--mime-type"], "image/avif\n"],
      ] as const) {
        const output: Uint8Array[] = [];
        const result = await createFileCommand().execute({
          command: "file", args: [...args, input], cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin: toByteSource(bytes),
          stdout: { async write(chunk) { output.push(chunk.slice()); } },
          stderr: { async write(chunk) { assert.fail(new TextDecoder().decode(chunk)); } },
        });
        assert.equal(result.exitCode, 0);
        assert.equal(Buffer.concat(output).toString(), expected);
      }
    }
  } finally { await fs.destroy(); }
});
