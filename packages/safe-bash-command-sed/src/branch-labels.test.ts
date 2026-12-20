import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

// Recorded GNU sed 4.9 behavior with LC_ALL=C; no native reference runs in tests.
for (const [script, exitCode, stdout, stderr] of [
  ...["b absent", "t absent", "T absent", "2b absent"].map(script =>
    [script, 4, "", "sed: can't find label for jump to `absent'\n"] as const),
  ["b", 0, "a\nb\n", ""],
  ["b done;:done", 0, "a\nb\n", ""],
  ["s/", 1, "", "sed: unterminated delimited expression\n"],
] as const) {
  for (const file of [false, true]) test(`sed ${script} with ${file ? "file" : "stdin"} input`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/input", new TextEncoder().encode("a\nb\n"));
    const read = t.mock.method(fs, "read");
    let consumed = false, output = "", diagnostic = "";
    const values = createCommandArguments([script, ...(file ? ["/input"] : [])]);
    const result = await createSedCommand().execute({
      command: "sed", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" }, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        consumed = true;
        yield new TextEncoder().encode("a\nb\n");
      } },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } },
    });
    assert.equal(result.exitCode, exitCode, diagnostic);
    assert.equal(output, stdout);
    assert.equal(diagnostic, stderr);
    if (exitCode !== 0) {
      assert.equal(consumed, false, "invalid programs must not consume stdin");
      assert.equal(read.mock.callCount(), 0, "invalid programs must not read input files");
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input")), "a\nb\n");
  });
}
