import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./computed-style-cases.json" with {type: "json"};

// Expected values and presentation captured from Mike yq 4.54.3.
for (const item of cases) test(`yq computed style: ${item.args.at(-1)} on ${item.input.trim()}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!, stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});

for (const limits of [{maxSteps: 8}, {maxOutputBytes: 8}]) test(`yq computed style respects ${Object.keys(limits)[0]}`, async () => {
  let stderr = "";
  const result = await createYqCommand({limits}).execute({
    command: "yq", ...createCommandArguments(["(null + .[]) | style"]),
    cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!,
    stdin: toByteSource(JSON.stringify(Array.from({length: 64}, () => "same"))), signal: new AbortController().signal,
    stdout: {async write() {}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("limit"), stderr);
});
