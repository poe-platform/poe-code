import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file recognizes extensionless MNG with bounded prefix reads", async () => {
  const fs = createMemoryFuseFileSystem();
  const header = Buffer.from("8a4d4e470d0a1a0a0000001c4d484452000000100000000c000003e8000000010000000100000001000000018251303d", "hex");
  try {
    await writeFuseFile(fs, "/sample", header);
    for (const [args, expected] of [
      [["-b", "/sample"], "MNG video data, 16 x 12"],
      [["-b", "--mime-type", "/sample"], "video/x-mng"],
      [["-b", "-"], "MNG video data, 16 x 12"],
    ] as const) {
      let closed = false;
      const stdin = (async function* () {
        try {
          yield header.subarray(0, 33);
          assert.fail("read beyond the conclusive MNG prefix");
        } finally { closed = true; }
      })();
      const output: string[] = [];
      const result = await createFileCommand().execute({
        command: "file", args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: args.at(-1) === "-" ? stdin : toByteSource(""),
        stdout: { async write(bytes) { output.push(new TextDecoder().decode(bytes)); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(output.join(""), expected + "\n");
      if (args.at(-1) === "-") assert.equal(closed, true);
    }
  } finally { await fs.destroy(); }
});
