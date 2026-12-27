import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

// Recorded GNU sed 4.9, LC_ALL=C.UTF-8; maintained tests need no native sed.
const cases = [
  ["Straße", "STRAßE", "straße"],
  ["İ", "İ", "i"],
  ["ﬃ", "ﬃ", "ﬃ"],
  ["École", "ÉCOLE", "école"],
  ["ASCIIabc", "ASCIIABC", "asciiabc"],
  ["ı", "I", "ı"],
  ["Σς", "ΣΣ", "σς"],
] as const;

for (const [input, upper, lower] of cases) {
  for (const [script, expected] of [["s/.*/\\U&/", upper], ["s/./\\u&/g", upper], ["s/.*/\\L&/", lower], ["s/./\\l&/g", lower]] as const) {
    test(`sed GNU single-character conversion: ${script} on ${input}`, async () => {
      const values = createCommandArguments([script]);
      const output: Buffer[] = [];
      const result = await createSedCommand().execute({
        command: "sed", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C.UTF-8" },
        fs: createMemoryFuseFileSystem(), stdin: toByteSource(input + "\n"),
        stdout: { async write(bytes) { output.push(Buffer.from(bytes)); } },
        stderr: { async write() { assert.fail("unexpected diagnostic"); } },
        signal: new AbortController().signal,
      });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(output).toString(), expected + "\n");
    });
  }
}
