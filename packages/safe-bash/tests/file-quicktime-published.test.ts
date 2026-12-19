import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file recognizes QuickTime content and ignores misleading extensions", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/sample", Buffer.from("0000001866747970717420200000000069736f6d6d703432", "hex"));
  await writeFuseFile(fs, "/text.mov", Buffer.from("ordinary text\n"));
  for (const [path, expected] of [["/sample", "video/quicktime"], ["/text.mov", "text/plain"]] as const) {
    const output: Uint8Array[] = [];
    const result = await createFileCommand({ limits: { maxSniffBytes: 12 } }).execute({
      command: "file", args: ["-b", "--mime-type", path], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { output.push(bytes.slice()); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(output).toString(), expected + "\n");
  }
});
