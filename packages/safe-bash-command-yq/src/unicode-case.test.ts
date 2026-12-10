import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./unicode-case-cases.json" with {type: "json"};

// Expected output captured from Mike Farah yq 4.54.3.
for (const item of cases) test(`yq simple Unicode casing: ${item.name}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});

for (const inplace of [false, true]) test(`yq casing bounds UTF-8 growth${inplace ? " before replacing files" : ""}`, async () => {
  const input = "ȿ\n";
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.yaml", new TextEncoder().encode(input));
  let stdout = "", stderr = "";
  const args = inplace ? ["-i", "upcase", "/input.yaml"] : ["upcase"];
  const result = await createYqCommand({limits: {maxScalarBytes: 2}}).execute({
    command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [1, "", "Error: yq limit exceeded: maxScalarBytes\n"]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.yaml")), input);
});
