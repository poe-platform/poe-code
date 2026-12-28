import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-helpers.js";

const zeroIndent = '[\n1,\n{\n"a": 2\n}\n]\n';
const compact = '[1,{"a":2}]\n';
const tabs = '[\n\t1,\n\t{\n\t\t"a": 2\n\t}\n]\n';

for (const asyncArguments of [false, true]) {
  for (const [flags, expected] of [
    [["--indent", "0"], zeroIndent],
    [["-c", "--indent", "0"], zeroIndent],
    [["--indent", "0", "-c"], compact],
    [["--tab", "--indent", "0"], zeroIndent],
    [["--indent", "0", "--tab"], tabs],
    [["-c", "--tab"], tabs],
    [["--tab", "-c"], compact],
    [["-c"], compact],
    [["--indent", "1"], '[\n 1,\n {\n  "a": 2\n }\n]\n'],
    [[], '[\n  1,\n  {\n    "a": 2\n  }\n]\n'],
  ] satisfies [string[], string][]) {
    test(`jq ${flags.join(" ")} with async arguments ${asyncArguments}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/empty", new Uint8Array());
      const prefix = asyncArguments ? ["--rawfile", "unused", "/empty"] : [];
      for (const [input, stdout] of [["[1,{\"a\":2}]", expected], ["42", "42\n"], ['"value"', '"value"\n'], ["null", "null\n"], ["[]", "[]\n"], ["{}", "{}\n"]]) {
        const result = await run([...prefix, ...flags, "."], input, {}, { fs });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, stdout);
      }
    });
  }
}
