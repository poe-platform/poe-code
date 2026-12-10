import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

for (const [input, expected] of [
  ["[{ok: true}, 1]", '[{"ok":true},1]\n'],
  ["[1, {ok: true}]", '[1,{"ok":true}]\n'],
  ["{threshold: 3, values: [4, 5]}", '{"threshold":3,"values":[4,5]}\n'],
  ["{nested: {ok: true}, values: [null, false]}", '{"nested":{"ok":true},"values":[null,false]}\n'],
  ['{"api:v2": "ready, now"} # comment', '{"api:v2":"ready, now"}\n'],
  ["# comment\n[{ok: true}, 1]\n", '[{"ok":true},1]\n'],
  ["[{ok: true}]\n---\n{ok: false}\n", '[{"ok":true}]\n{"ok":false}\n'],
]) test(`yq reads root flow collections: ${input}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(["-I0", "-o=json", "."]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(input!),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
});
