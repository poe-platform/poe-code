import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createColumnCommand } from "./index.js";

// Recorded before changing formatted-table allocation. Reuse the command to
// exercise row-local fragments and invocation-local flags and width statistics.
test("formatted tables keep fragments aligned through reordered and ragged rows", async () => {
  const command = createColumnCommand();
  for (const [args, input, expected] of [
    [["-t", "-s:", "-o|", "-c7", "-O3,1,2", "-W1", "-R3"],
      "abcdef:x:1\na::22\n::3\nz\n", " 1|a|x\n  |b|\n  |c|\n  |d|\n  |e|\n  |f|\n22|a|\n 3| |\n  |z|\n"],
    [["-t", "-s:", "-o|", "-c3", "-T1", "-R2"],
      "界:a\nx:b\n", " |a\nx|b\n"],
    [["-t", "-s:", "-o|", "-c6", "-Cname=HEADING,wrap,strictwidth", "-Cname=B,right"],
      "abcde:x\na:yy\n", "HEADI|B\nabcde|x\na    |yy\n"],
    [["-t", "-s:", "-o|", "-c5", "-W1", "-T1"],
      "abcdef:x\na:y\n", "abc|x\na  |y\n"],
    [["-t", "-R0"], "x 1\ny 22\n", "x   1\ny  22\n"],
  ] as const) {
    let stdout = "", stderr = "";
    const result = await command.execute({
      command: "column", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal, stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" }, args.join(" "));
  }
});
