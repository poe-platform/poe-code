import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

// Recorded native ripgrep results, including UTF-8 byte offsets and controls.
for (const [escape, sensitive, insensitive] of [
  [String.raw`\u00E9`, "0:é\n", "0:é\n3:É\n"],
  [String.raw`\u{E9}`, "0:é\n", "0:é\n3:É\n"],
  [String.raw`\U000000E9`, "0:é\n", "0:é\n3:É\n"],
  [String.raw`\U{E9}`, "0:é\n", "0:é\n3:É\n"],
  [String.raw`\U0001F642`, "8:🙂\n", "8:🙂\n"],
  [String.raw`\u{1F642}`, "8:🙂\n", "8:🙂\n"],
  [String.raw`\x{E9}`, "0:é\n", "0:é\n3:É\n"],
  [String.raw`\x{1F642}`, "8:🙂\n", "8:🙂\n"],
  ["é", "0:é\n", "0:é\n3:É\n"],
] as const) {
  for (const pattern of [escape, `[${escape}]`]) {
    for (const ignoreCase of [false, true]) {
      test(`rg scalar escape ${pattern}, ignoreCase=${ignoreCase}`, async () => {
        for (const chunkSize of [1, 7, 64]) {
          const input = new TextEncoder().encode("é É e 🙂 x\n");
          const values = createCommandArguments(["-a", "-o", "-b", ...(ignoreCase ? ["-i"] : []), "-e", pattern, "-"]);
          let stdout = "", stderr = "";
          const result = await createRgCommand().execute({
            command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {},
            fs: createMemoryFuseFileSystem(),
            stdin: { async *[Symbol.asyncIterator]() {
              for (let offset = 0; offset < input.length; offset += chunkSize) yield input.slice(offset, offset + chunkSize);
            } },
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            signal: new AbortController().signal,
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          assert.equal(stdout, ignoreCase ? insensitive : sensitive, `chunk size ${chunkSize}`);
        }
      });
    }
  }
}
