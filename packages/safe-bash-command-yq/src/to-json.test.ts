import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./to-json-cases.json" with {type: "json"};

// Expected values and presentation captured from Mike yq 4.54.3.
for (const item of cases) test(`yq to_json: ${item.name}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});

for (const inplace of [false, true]) test(`yq to_json bounds collection strings${inplace ? " before in-place replacement" : ""}`, async () => {
  const input = "a: [one, two]\n";
  const fs = createMemoryFileSystem();
  await fs.writeFile("/input.yaml", new TextEncoder().encode(input));
  let stdout = "", stderr = "";
  const args = inplace ? ["-i", ".a |= to_json", "/input.yaml"] : [".a | to_json"];
  const result = await createYqCommand({limits: {maxScalarBytes: 3}}).execute({
    command: "yq", ...createCommandArguments(args),
    cwd: "/", env: {}, fs, stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [1, "", "Error: yq limit exceeded: maxScalarBytes\n"]);
  assert.equal(new TextDecoder().decode(await fs.readFile("/input.yaml")), input);
});

for (const expression of ["to_json(1000000)", "to_json(10)", "@json"]) test(`yq bounds JSON encoding output: ${expression}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand({limits: {maxOutputBytes: 16}}).execute({
    command: "yq", ...createCommandArguments([expression]),
    cwd: "/", env: {}, fs: createMemoryFileSystem(), stdin: toByteSource("a: [1, 2, 3, 4, 5]\n"), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [1, "", "Error: yq limit exceeded: maxOutputBytes\n"]);
});
