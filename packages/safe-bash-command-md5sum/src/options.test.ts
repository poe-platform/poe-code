import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createMd5sumCommand } from "./index.js";

test("md5sum uses GNU option ordering through its published engine", async () => {
  const hash = "d41d8cd98f00b204e9800998ecf8427e";
  const fs = createMemoryFuseFileSystem();
  for (const name of ["f", "--binary"]) await writeFuseFile(fs, "/" + name, new Uint8Array());
  for (const [args, env, expected] of [
    [["--te", "--tag"], {}, `MD5 (-) = ${hash}\n`],
    [["--te"], {}, `${hash}  -\n`],
    [["f", "--binary"], { POSIXLY_CORRECT: "" }, `${hash}  f\n${hash}  --binary\n`],
  ] as const) {
    let stdout = "", stderr = "";
    const result = await createMd5sumCommand().execute({
      command: "md5sum", args: [...args], cwd: "/", env, fs, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  }
});
