import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import {createYqCommand as createQueryYqCommand} from "./query.js";
import cases from "./assignment-token-cases.json" with {type: "json"};

// Expected output captured from Mike yq 4.54.3, including invalid assignments and valid slash-containing keys.
for (const item of cases) test(`yq assignment token: ${item.args.at(-1)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});


for (const operator of ["/", "//"]) for (const args of [["-i", `.a ${operator}= 2`, "/data.yaml"], ["-s", `.a ${operator}= 2`, ".", "/data.yaml"]]) test(`yq invalid assignment preserves files: ${args.join(" ")}`, async () => {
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
  assert.deepEqual([result.exitCode, stdout, stderr], [1, "", `Error: '${operator}' expects 2 args but there is 1\n`]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/data.yaml")), "a: 4\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/0.yml")), "old\n");
  assert.equal((await readFuseDirectory(fs, "/")).length, 2);
});

for (const [expression, input, expected] of [[".a /= 2", "a: 4\n", '"a": 2\n'], [".a //= 2", "a: null\n", '"a": 2\n']] as const) test(`internal query profile retains ${expression}`, async () => {
  let stdout = "", stderr = "";
  const result = await createQueryYqCommand().execute({
    command: "yq", ...createCommandArguments([expression]), cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, ""]);
});
