import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file recognizes M4A audio through the published MIME engine", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const output: Uint8Array[] = [];
    const result = await createFileCommand().execute({
      command: "file", args: ["-bi", "-"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: toByteSource(Buffer.from("00000018667479704d3441200000000069736f6d6d703432", "hex")),
      stdout: { async write(chunk) { output.push(chunk.slice()); } },
      stderr: { async write(chunk) { assert.fail(new TextDecoder().decode(chunk)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(output).toString(), "audio/x-m4a; charset=binary\n");
  } finally { await fs.destroy(); }
});
