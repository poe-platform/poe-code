import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createJqCommand } from "../src/commands/jq/index.js";

test("bundled jq accepts clustered and interleaved file-program flags", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/p", new TextEncoder().encode("1"));
    for (const args of [["-ncf", "/p"], ["-f", "-n", "/p"]]) {
      const output: string[] = [];
      const result = await createJqCommand().execute({
        command: "jq", args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { output.push(new TextDecoder().decode(bytes)); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(output.join(""), "1\n");
    }
  } finally { await fs.destroy(); }
});
