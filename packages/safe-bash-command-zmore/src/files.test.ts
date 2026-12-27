import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZmoreCommand } from "./index.js";

// GNU zmore adds 14-colon headings only when there are multiple operands.
for (const [files, expected] of [
  [["a.gz", "b.gz"], "::::::::::::::\na.gz\n::::::::::::::\nfirst\n::::::::::::::\nb.gz\n::::::::::::::\nsecond"],
  [["empty.gz", "plain"], "::::::::::::::\nempty.gz\n::::::::::::::\n::::::::::::::\nplain\n::::::::::::::\nplain\n"],
  [["b.gz", "a.gz"], "::::::::::::::\nb.gz\n::::::::::::::\nsecond::::::::::::::\na.gz\n::::::::::::::\nfirst\n"],
  [["a.gz"], "first\n"],
  [["b.gz"], "second"],
  [["empty.gz"], ""],
  [["plain"], "plain\n"],
] satisfies [string[], string][]) {
  test(`zmore preserves operand identities: ${files.join(" ")}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const inputs = { "a.gz": gzipSync("first\n"), "b.gz": gzipSync("second"),
      "empty.gz": gzipSync(""), plain: Buffer.from("plain\n") };
    for (const [file, bytes] of Object.entries(inputs)) await writeFuseFile(fs, `/${file}`, bytes);
    const args = createCommandArguments(files);
    let stdout = "", stderr = "";
    const result = await createZmoreCommand({ maxDecodedBytes: 12 }).execute({
      command: "zmore", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
    for (const [file, bytes] of Object.entries(inputs)) {
      assert.deepEqual(await readFuseFile(fs, `/${file}`), new Uint8Array(bytes));
    }
  });
}
