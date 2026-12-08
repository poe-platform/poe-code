import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./sort-keys-cases.json" with {type: "json"};

// Includes reference output captured from Mike yq 4.54.3.
for (const item of cases) test(`yq sort_keys: ${item.args.join(" ")} on ${JSON.stringify(item.input || ("env" in item ? item.env : undefined))}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: "env" in item ? item.env : {}, fs: createMemoryFileSystem().fuse!, stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], item.expected);
});

for (const limits of [{maxSteps: 100}, {maxOutputBytes: 8}, {maxNodes: 100}]) test(`yq sort_keys respects ${Object.keys(limits)[0]}`, async () => {
  let stderr = "";
  const result = await createYqCommand({limits}).execute({
    command: "yq", ...createCommandArguments(["sort_keys(..)"]),
    cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!,
    stdin: toByteSource(JSON.stringify(Object.fromEntries(Array.from({length: 64}, (_, i) => [`key${64 - i}`, {z: 2, a: 1}])))),
    signal: new AbortController().signal,
    stdout: {async write() {}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
});

test("yq sort_keys charges comparisons of long keys", async () => {
  const input = JSON.stringify(Object.fromEntries(Array.from({length: 16}, (_, i) => [`${"x".repeat(256)}${16 - i}`, i])));
  for (const expression of [".", "sort_keys(.)"]) {
    let stderr = "";
    const result = await createYqCommand({limits: {maxSteps: 23000}}).execute({
      command: "yq", ...createCommandArguments([expression]),
      cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!, stdin: toByteSource(input), signal: new AbortController().signal,
      stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode, expression === "." ? 0 : 1, stderr);
    assert.equal(stderr, expression === "." ? "" : "Error: yq limit exceeded: maxSteps\n");
  }
});
