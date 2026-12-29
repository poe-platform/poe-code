import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

const cases: readonly (readonly [readonly string[], string, string])[] = [
  ...["a.b", String.raw`a\x00b`, String.raw`a[\x00]b`, "a[^x]b", "(?s)a.b", "a[[:cntrl:]]b"].map(
    pattern => [["-U", "--null-data", pattern], "a\0b\0", "a\0b\0"] as const,
  ),
  [["-U", "--null-data", "a.b"], "a\nb\0", ""],
  [["-U", "--null-data", "a.b"], "a\0c\0", ""],
  [["-U", "--null-data", "(?s)a.b"], "a\nb\0", "a\nb\0"],
  [["-U", "--null-data", String.raw`(?P<base>.+)\.txt$`], "file.txt\0", ""],
  [["-U", "--null-data", String.raw`(?P<base>.+)\.txt$`], "file.txt", "file.txt\0"],
  [["-U", "--null-data", "b$"], "a\0b\0", ""],
  [["-U", "--null-data", "^b"], "a\0b\0", ""],
  [["--null-data", "a.b"], "a\0b\0", ""],
  [["-U", "a.b"], "a\nb\n", ""],
  [["-U", "(?s)a.b"], "a\nb\n", "a\nb\n"],
];

for (const [args, input, expected] of cases) {
  for (const chunkSize of [1, 7, 64]) {
    test(`rg streamed multiline ${JSON.stringify(args)} ${JSON.stringify(input)} chunks=${chunkSize}`, async () => {
      const values = createCommandArguments(["-a", "-o", ...args, "-"]);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const bytes = Buffer.from(input);
      const result = await createRgCommand().execute({
        command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(),
        stdin: (async function* () {
          for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
        })(),
        stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
        stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
        signal: new AbortController().signal,
      });
      assert.deepEqual(Buffer.concat(stderr), Buffer.alloc(0));
      assert.deepEqual(Buffer.concat(stdout), Buffer.from(expected));
      assert.equal(result.exitCode, expected ? 0 : 1);
    });
  }
}
