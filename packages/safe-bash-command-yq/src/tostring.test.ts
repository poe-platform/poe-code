import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./tostring-cases.json" with {type: "json"};

// Expected values and presentation captured from Mike yq 4.54.3.
for (const item of cases) test(`yq tostring: ${item.name}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});

for (const operator of ["tostring", "to_string"]) for (const inplace of [false, true]) test(`yq ${operator} bounds collection strings${inplace ? " before in-place replacement" : ""}`, async () => {
  const input = "a: [one, two]\n";
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.yaml", new TextEncoder().encode(input));
  let stdout = "", stderr = "";
  const args = inplace ? ["-i", `.a |= ${operator}`, "/input.yaml"] : [`.a | ${operator}`];
  const result = await createYqCommand({limits: {maxScalarBytes: 3}}).execute({
    command: "yq", ...createCommandArguments(args),
    cwd: "/", env: {}, fs: fs, stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [1, "", "Error: yq limit exceeded: maxScalarBytes\n"]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.yaml")), input);
});
