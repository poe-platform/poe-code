import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createMd5sumCommand } from "./index.js";

test("md5sum exposes GNU diagnostics through its published checksum engine", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/empty", new Uint8Array());
    for (const [args, input, exitCode, expected, warning] of [
      [["--invalid"], "", 1, "", "md5sum: unrecognized option '--invalid'\nTry 'md5sum --help' for more information.\n"],
      [["-cw"], "bad\nd41d8cd98f00b204e9800998ecf8427e  empty\n", 0, "empty: OK\n",
        "md5sum: 'standard input': 1: improperly formatted MD5 checksum line\nmd5sum: WARNING: 1 line is improperly formatted\n"],
    ] as const) {
      let stdout = "", stderr = "";
      const result = await createMd5sumCommand().execute({
        command: "md5sum", args: [...args], cwd: "/", env: {}, fs, stdin: toByteSource(input),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode, stdout: expected, stderr: warning });
    }
  } finally { await fs.destroy(); }
});
