import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./null-output-cases.json" with {type: "json"};

// Expected output captured from Mike yq 4.54.3, including explicit and implicit null documents.
for (const item of cases) test(`yq null output: ${item.args.at(-1)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});


test("yq literal null reaches in-place and split outputs", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data.yaml", new TextEncoder().encode("a: 1\n"));
  for (const args of [["-s", '"result"', "null", "/data.yaml"], ["-i", "null", "/data.yaml"]]) {
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs: fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result.yml")), "null\n");
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/data.yaml")), "null\n");
});
