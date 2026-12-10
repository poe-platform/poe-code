import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./to-json-cases.json" with {type: "json"};
import mergeCases from "./json-merge-cases.json" with {type: "json"};
import errors from "./json-merge-errors.json" with {type: "json"};

// JSON output captured from Mike yq 4.54.3; metadata cases require retaining the source YAML.
for (const item of [...cases.map(item => ({env: {}, warning: false, ...item})), ...mergeCases]) test(`yq to_json: ${item.name}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: item.env, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  if (item.warning) {
    assert.ok(stderr.includes("--yaml-fix-merge-anchor-to-spec is false"), stderr);
    stderr = "";
  }
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});

for (const inplace of [false, true]) test(`yq to_json bounds collection strings${inplace ? " before in-place replacement" : ""}`, async () => {
  const input = "a: [one, two]\n";
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.yaml", new TextEncoder().encode(input));
  let stdout = "", stderr = "";
  const args = inplace ? ["-i", ".a |= to_json", "/input.yaml"] : [".a | to_json"];
  const result = await createYqCommand({limits: {maxScalarBytes: 3}}).execute({
    command: "yq", ...createCommandArguments(args),
    cwd: "/", env: {}, fs: fs, stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [1, "", "Error: yq limit exceeded: maxScalarBytes\n"]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.yaml")), input);
});

for (const expression of ["to_json(1000000)", "to_json(10)", "@json"]) test(`yq bounds JSON encoding output: ${expression}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand({limits: {maxOutputBytes: 16}}).execute({
    command: "yq", ...createCommandArguments([expression]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource("a: [1, 2, 3, 4, 5]\n"), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [1, "", "Error: yq limit exceeded: maxOutputBytes\n"]);
});

for (const item of errors) for (const environment of [false, true]) test(`yq JSON merge ${item.name}: ${item.args.at(-1)} (env: ${environment})`, async () => {
  let stdout = "", stderr = "";
  const args = [...item.args];
  if (environment) {
    args.unshift("-n");
    args[args.length - 1] = `env(DOC) | ${args.at(-1)}`;
  }
  const result = await createYqCommand({limits: {maxOutputBytes: item.maxOutputBytes ?? Infinity}}).execute({
    command: "yq", ...createCommandArguments(args),
    cwd: "/", env: {DOC: item.input}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(environment ? "" : item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.notEqual(result.exitCode, 0);
  assert.equal(stdout, "");
  assert.ok(item.error.some(message => stderr.includes(message)), stderr);
});
