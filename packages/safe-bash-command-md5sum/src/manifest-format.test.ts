import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createMd5sumCommand } from "./index.js";

test("md5sum uses the manifest format through its published checksum engine", async () => {
  const hash = "d41d8cd98f00b204e9800998ecf8427e";
  const fs = createMemoryFuseFileSystem();
  for (const name of ["f", " f", "*f"]) await writeFuseFile(fs, `/${name}`, new Uint8Array());
  for (const [manifest, exitCode, expected, warning] of [
    [`${hash} f\n${hash}  f\n${hash} *f\n`, 0, "f: OK\n f: OK\n*f: OK\n", ""],
    [`${hash}  f\n${hash} f\n`, 1, "f: OK\n", "md5sum: WARNING: 1 improperly formatted checksum line(s)\n"],
  ] as const) {
    let stdout = "", stderr = "";
    const result = await createMd5sumCommand().execute({
      command: "md5sum", args: ["-c", "--strict"], cwd: "/", env: {}, fs,
      stdin: toByteSource(manifest),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode, stdout: expected, stderr: warning });
  }
});
