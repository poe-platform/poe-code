import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./decimal-token-cases.json" with {type: "json"};

// Expected output captured from Mike yq 4.54.3, including malformed decimals and valid numeric traversal.
for (const item of cases) test(`yq decimal token: ${item.args.at(-1)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});

for (const expression of ["1.e3", "1-1"]) for (const args of [["-i", `.a = ${expression}`, "/data.yaml"], ["-s", expression, ".", "/data.yaml"]]) test(`yq malformed decimal does not publish: ${args.join(" ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data.yaml", new TextEncoder().encode("a: old\n"));
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [1, "", "Error: bad expression, please check expression syntax\n"]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/data.yaml")), "a: old\n");
  assert.deepEqual(await readFuseDirectory(fs, "/"), [{name: new TextEncoder().encode("data.yaml"), type: "file", nextOffset: 1n}]);
});
