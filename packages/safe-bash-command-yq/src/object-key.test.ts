import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./object-key-cases.json" with {type: "json"};

// Expected output captured from Mike yq 4.54.3; object keys are expressions, not implicit strings.
for (const item of cases) test(`yq object keys: ${item.args.at(-1)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});

for (const args of [["-i", `{value: 1}`, "/data.yaml"], ["-s", `{value: 1}`, ".", "/data.yaml"]]) test(`yq invalid object key preserves files: ${args.join(" ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data.yaml", new TextEncoder().encode("a: 4\n"));
  await writeFuseFile(fs, "/0.yml", new TextEncoder().encode("old\n"));
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [1, "", 'Error: 1:2: lexer: invalid input text "value: 1}"\n']);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/data.yaml")), "a: 4\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/0.yml")), "old\n");
  assert.equal((await readFuseDirectory(fs, "/")).length, 2);
});
