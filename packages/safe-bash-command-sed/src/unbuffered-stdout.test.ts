import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

for (const flag of ["-u", "--unbuffered", ""]) {
  for (const [script, options, expected] of [
    ["s/a/A/", [], "Alpha\n"],
    ["p", ["-n"], "alpha\n"],
    ["=", ["-n"], "1\n"],
    ["a tail", ["-n"], "tail\n"],
  ] as const) {
    test(`sed ${flag || "buffered"} emits ${script} before requesting more input`, async () => {
      let stdout = "", stderr = "";
      let beforeNextInput: string | undefined;
      const values = createCommandArguments([...options, ...(flag ? [flag] : []), script]);
      const result = await createSedCommand().execute({
        command: "sed", args: values.args, argumentValues: values, cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
        stdin: {
          async *[Symbol.asyncIterator]() {
            yield new TextEncoder().encode("alpha\n");
            beforeNextInput = stdout;
          },
        },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(stdout, expected);
      assert.equal(beforeNextInput, flag ? expected : "");
    });
  }
}
