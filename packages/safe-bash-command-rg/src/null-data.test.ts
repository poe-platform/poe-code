import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

// Recorded ripgrep output: LF is filename data in a NUL-delimited record.
for (const [pattern, replacement, expected] of [
  [String.raw`[^/]+\.txt$`, undefined, "two\nlines.txt\0plain.txt\0"],
  [String.raw`[^\x00]+\.txt$`, undefined, "dir/two\nlines.txt\0plain.txt\0"],
  [String.raw`([^/]+)\.txt$`, "<$1>", "<two\nlines>\0<plain>\0"],
  [String.raw`(?P<base>[^/]+)\.txt$`, "<${base}>", "<two\nlines>\0<plain>\0"],
  [String.raw`[^/\x0a]+\.txt$`, undefined, "lines.txt\0plain.txt\0"],
  [String.raw`[\s\S]+\.txt$`, undefined, "dir/two\nlines.txt\0plain.txt\0"],
  [String.raw`.+\.txt$`, undefined, "lines.txt\0plain.txt\0"],
  [String.raw`(?s).+\.txt$`, undefined, "dir/two\nlines.txt\0plain.txt\0"],
] as const) {
  for (const chunkSize of [1, 7, 64]) {
    test(`rg NUL records: ${pattern}, replacement=${replacement}, chunks=${chunkSize}`, async t => {
      const input = Buffer.from("dir/two\nlines.txt\0plain.txt\0");
      const values = createCommandArguments([
        "-a", "--null-data", "-o", ...(replacement === undefined ? [] : ["--replace", replacement]), pattern, "-",
      ]);
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createRgCommand().execute({
        command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
        stdin: (async function* () {
          for (let offset = 0; offset < input.length; offset += chunkSize) yield input.subarray(offset, offset + chunkSize);
        })(),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        signal: new AbortController().signal,
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(Buffer.concat(stderr), Buffer.alloc(0));
      assert.deepEqual(Buffer.concat(stdout), Buffer.from(expected));
    });
  }
}
