import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createShufCommand } from "./index.js";

// GNU coreutils 9.7 skips ordinary input entirely when the requested count is zero.
for (const operands of [[], ["-"], ["/input"], ["/missing"]]) {
  test(`repeat with zero count skips input: ${operands.join(" ") || "stdin"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new TextEncoder().encode("only_one\n"));
    await writeFuseFile(fs, "/output", new TextEncoder().encode("old output\n"));
    let reads = 0, stdout = "", stderr = "";
    const result = await createShufCommand({ limits: { maxInputBytes: 1 } }).execute({
      command: "shuf", args: ["-r", "-n0", ...operands, "-o", "/output"],
      cwd: "/", env: { LC_ALL: "C" }, fs, signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() {
        reads++;
        throw new Error("stdin must remain unread");
      } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr, reads }, {
      exitCode: 0, stdout: "", stderr: "", reads: 0,
    });
    assert.deepEqual(await readFuseFile(fs, "/output"), new Uint8Array());
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input")), "only_one\n");
  });
}

test("repeat with a positive count reads the named file without consuming stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("only_one\n"));
  let stdout = "", stderr = "";
  const result = await createShufCommand().execute({
    command: "shuf", args: ["-r", "-n2", "/input"],
    cwd: "/", env: { LC_ALL: "C" }, fs, signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() { throw new Error("stdin must remain unread"); } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
    exitCode: 0, stdout: "only_one\nonly_one\n", stderr: "",
  });
});
