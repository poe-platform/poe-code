import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./env-document-cases.json" with {type: "json"};
import headerCases from "./env-header-cases.json" with {type: "json"};
import nodeCases from "./env-header-node-cases.json" with {type: "json"};
import metadataCases from "./env-metadata-cases.json" with {type: "json"};

// Includes reference output captured from Mike yq 4.54.3.
for (const item of [...cases, ...headerCases, ...nodeCases, ...metadataCases]) test(`yq environment document: ${item.args.at(-1)} on ${JSON.stringify(item.env)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: item.env, fs: createMemoryFileSystem().fuse!, stdin: toByteSource("input" in item && typeof item.input === "string" ? item.input : ""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.equal(result.exitCode, item.exitCode);
  assert.equal(stdout, item.stdout);
  if (item.exitCode) assert.ok(stderr.length > 0);
  else assert.equal(stderr, "");
});

for (const limits of [{maxSteps: 8}, {maxDocumentBytes: 16}, {maxParserNodes: 4}]) test(`yq env respects ${Object.keys(limits)[0]}`, async () => {
  let stderr = "";
  const result = await createYqCommand({limits}).execute({
    command: "yq", ...createCommandArguments(["-n", "env(YQ_PARITY_VALUE)"]),
    cwd: "/", env: {YQ_PARITY_VALUE: "[1, 2, 3, 4, 5, 6, 7, 8]"}, fs: createMemoryFileSystem().fuse!,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("limit"), stderr);
});

for (const fromEnv of [false, true]) test(`yq preserves nested node comments from ${fromEnv ? "env" : "stdin"}`, async () => {
  const input = "outer:\n  # child\n  {x: 1} # tail\n";
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(fromEnv ? ["-n", "env(VALUE) | .outer"] : [".outer"]),
    cwd: "/", env: fromEnv ? {VALUE: input} : {}, fs: createMemoryFileSystem().fuse!,
    stdin: toByteSource(fromEnv ? "" : input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, "# child\n{x: 1} # tail\n", ""]);
});
