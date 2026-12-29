import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

// ripgrep 16: LF is content inside a NUL record, independently of -U.
for (const pattern of [String.raw`a\nb`, String.raw`a[\n]b`, String.raw`a\x0Ab`, String.raw`a[\x0A]b`, String.raw`a[\s\S]b`, "(?s)a.b"]) {
  for (const multiline of [false, true]) {
    for (const chunkSize of [1, 7, 64]) {
      for (const [input, expected, exitCode] of [
        ["a\nb\0", "a\nb\0", 0],
        ["ab\0", "", 1],
        ["a\n\0b\0", "", 1],
      ] as const) {
        test(`rg NUL escape ${pattern}, multiline=${multiline}, chunks=${chunkSize}, input=${JSON.stringify(input)}`, async () => {
          const values = createCommandArguments(["-a", "--null-data", "-o", ...(multiline ? ["-U"] : []), pattern, "-"]);
          const bytes = new TextEncoder().encode(input);
          let stdout = "", stderr = "";
          const result = await createRgCommand().execute({
            command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {},
            fs: createMemoryFuseFileSystem(),
            stdin: (async function* () {
              for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
            })(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            signal: new AbortController().signal,
          });
          assert.equal(result.exitCode, exitCode, stderr);
          assert.equal(stderr, "");
          assert.equal(stdout, expected);
        });
      }
    }
  }
}
