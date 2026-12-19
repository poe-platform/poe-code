import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file identifies extensionless farbfeld headers", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sample", Buffer.from("6661726266656c64000000100000000c", "hex"));
    for (const [args, expected] of [
      [[], "farbfeld image data, 16x12\n"],
      [["--mime-type"], "application/octet-stream\n"],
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

test("bundled file closes split farbfeld stdin after its conclusive prefix", async () => {
  const fs = createMemoryFuseFileSystem();
  let closed = false;
  const bytes = new Uint8Array(33);
  bytes.set(Buffer.from("6661726266656c64000000100000000c", "hex"));
  const stdin = (async function* () {
    try {
      for (const byte of bytes) yield Uint8Array.of(byte);
      assert.fail("read beyond the conclusive prefix");
    } finally { closed = true; }
  })();
  const output: Uint8Array[] = [];
  try {
    const result = await createFileCommand().execute({
      command: "file", args: ["-b", "-"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin,
      stdout: { async write(chunk) { output.push(chunk.slice()); } },
      stderr: { async write(chunk) { assert.fail(new TextDecoder().decode(chunk)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(output).toString(), "farbfeld image data, 16x12\n");
    assert.equal(closed, true);
  } finally { await fs.destroy(); }
});
