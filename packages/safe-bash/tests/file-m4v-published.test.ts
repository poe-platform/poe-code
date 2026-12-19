import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file preserves the M4V MIME type for files and stdin", async () => {
  const bytes = Buffer.from("00000018667479704d3456200000000069736f6d6d703432", "hex");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sample", bytes);
    for (const input of ["/sample", "-"]) {
      const output: Uint8Array[] = [];
      const result = await createFileCommand().execute({
        command: "file", args: ["-bi", input], cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(bytes),
        stdout: { async write(chunk) { output.push(chunk.slice()); } },
        stderr: { async write(chunk) { assert.fail(new TextDecoder().decode(chunk)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(output).toString(), "video/x-m4v; charset=binary\n");
    }
  } finally { await fs.destroy(); }
});
