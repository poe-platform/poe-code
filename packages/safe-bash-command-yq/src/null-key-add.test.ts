import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./null-key-add-cases.json" with {type: "json"};

// Recorded Mike yq 4.53.3 and 4.54.3 results; no native executable in CI.
const additionCases = cases as [string, string, string, string, number][];
for (const [input, path] of [["null: value\n", "null"], ["~: value\n", "~"], ['!!null "null": value\n', "null"]] as const) {
  additionCases.push([input, '[... | select(is_key) | . + 0 | [., is_key, iskey, path, key]]',
    `[[0,false,false,["${path}"],null]]\n`, "", 0]);
}

for (const [input, expression, expected, diagnostic, exitCode] of additionCases) {
  test(`yq null-key addition: ${expression} on ${input.trim()}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "", live = 0;
    try {
      await writeFuseFile(fs, "/input.yml", new TextEncoder().encode(input));
      const result = await createYqCommand().execute({
        command: "yq", ...createCommandArguments(["-o=json", "-I=0", expression, "input.yml"]),
        fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
        memoryBudget: {reserve(bytes) {live += bytes; return () => {live -= bytes;};}},
        stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [exitCode, expected, diagnostic]);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.yml")), input);
      assert.equal(live, 0);
    } finally {await fs.destroy();}
  });
}
