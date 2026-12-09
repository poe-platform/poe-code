import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./explicit-blank-block-cases.json" with {type: "json"};

// Expected values and presentation captured from Mike yq 4.54.3.
const commentCases = [
  {input: "a: |2 # note\n    \nb: value\n", args: ["--unwrapScalar=false", "."], stdout: "a: |2 # note\n    \nb: value\n", stderr: "", exitCode: 0},
];
for (const item of [...cases, ...commentCases]) test(`yq explicit-indent blank block: ${item.args.at(-1)} on ${JSON.stringify(item.input)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});
