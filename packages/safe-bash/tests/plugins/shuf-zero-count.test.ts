import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createShufCommand } from "../../src/shuf.js";


test("public shuf zero-count repetition leaves stdin unread", async () => {
  let reads = 0, stdout = "", stderr = "";
  const result = await createShufCommand().execute({
    command: "shuf", args: ["-r", "-n0", "/missing"], cwd: "/", env: { LC_ALL: "C" },
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() { reads++; throw new Error("stdin must remain unread"); } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout, stderr, reads }, {
    exitCode: 0, stdout: "", stderr: "", reads: 0,
  });
});
