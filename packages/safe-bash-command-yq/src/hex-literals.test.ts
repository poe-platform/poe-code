import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./hex-literal-cases.json" with {type: "json"};

// Expected output captured from Mike yq 4.54.3, including hexadecimal YAML, expressions and decimal controls.
// Failed encoding preserves destinations under the safe-shell contract, including split JSON output.
for (const item of cases) test(`yq hexadecimal values: ${item.args.at(-1)} input=${item.input}`, async () => {
  let stdout = "", stderr = "";
  const fs = createMemoryFuseFileSystem();
  for (const [path, content] of Object.entries(item.files ?? {})) await writeFuseFile(fs, `/${path}`, new TextEncoder().encode(content));
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: fs, stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
  for (const [path, expected] of Object.entries(item.expectedFiles ?? {})) assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/${path}`)), expected);
});

for (const [expression, message] of [
  ["0x8000000000000000", 'strconv.ParseInt: parsing "8000000000000000": value out of range'],
  ["9223372036854775807 + 1", "9223372036854775807 + 1 overflows int64"],
] as const) for (const mode of ["inplace", "split"]) test(`yq ${mode} preserves files on ${expression}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data.yaml", new TextEncoder().encode("a: old\n"));
  const args = mode === "inplace" ? ["-i", `.a = (${expression})`, "/data.yaml"] : ["-s", expression, ".", "/data.yaml"];
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [1, "", `Error: ${message}\n`]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/data.yaml")), "a: old\n");
  assert.deepEqual(await readFuseDirectory(fs, "/"), [{name: new TextEncoder().encode("data.yaml"), type: "file", nextOffset: 1n}]);
});
