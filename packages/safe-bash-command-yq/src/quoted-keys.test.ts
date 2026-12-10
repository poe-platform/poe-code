import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

for (const [key, value] of [
  ['"a\\tb"', "a\tb"], ['"it\\"s"', 'it"s'], ['"a\\\\b"', "a\\b"],
  ['"\\u03bb"', "λ"], ["'it''s'", "it's"], ["''", ""], ["plain", "plain"],
] as const) test(`yq decodes the ${key} mapping key`, async () => {
  for (const [document, prefix] of [
    [`${key}: keep\n`, ""], [`{${key}: keep}\n`, ""],
    [`- ${key}: keep\n`, ".[0] | "], [`[{${key}: keep}]\n`, ".[0] | "],
  ]) {
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(["-ojson", `${prefix}keys | .[0]`]), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(document!), signal: new AbortController().signal,
      stdout: {async write(bytes) { stdout += new TextDecoder().decode(bytes); }},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }},
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, `${JSON.stringify(value)}\n`);
  }
});
