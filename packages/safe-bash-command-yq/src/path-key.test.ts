import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./path-key-cases.json" with {type: "json"};
import valueCases from "./path-value-cases.json" with {type: "json"};

// Expected values and presentation captured from Mike yq 4.54.3.
for (const item of [...cases, ...valueCases]) test(`yq path/key: ${item.args.at(-1)} on ${JSON.stringify(item.input)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});

test("yq bounds accumulated path components", async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand({limits: {maxNodes: 1500}}).execute({
    command: "yq", ...createCommandArguments(["[.[][] | path]"]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(JSON.stringify(Array.from({length: 20}, () => Array(20).fill(1)))), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /maxNodes/u);
});
