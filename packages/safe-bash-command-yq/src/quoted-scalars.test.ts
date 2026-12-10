import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

for (const [scalar, value] of [
  ["'true'", "true"], ["'false'", "false"], ["'null'", "null"], ["'~'", "~"],
  ["'12'", "12"], ["'0x12'", "0x12"], ["'it''s'", "it's"],
  ["'''leading'", "'leading"], ["'trailing'''", "trailing'"],
  ["'a\\tb'", "a\\tb"], ['"a\\tb"', "a\tb"],
  ["true", true], ["null", null], ["12", 12],
] as const) test(`yq preserves ${scalar} scalar semantics`, async () => {
  for (const document of [`key: ${scalar}\n`, `{key: ${scalar}}\n`]) {
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(["-ojson", ".key"]), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(document), signal: new AbortController().signal,
      stdout: {async write(bytes) { stdout += new TextDecoder().decode(bytes); }},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }},
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, `${JSON.stringify(value)}\n`);
  }
});
