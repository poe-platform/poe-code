import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./fallback-precedence-cases.json" with {type: "json"};

// Expected output captured from Mike yq 4.54.3, including assignment, fallback, pipes and parentheses.
for (const item of cases) test(`yq fallback precedence: ${item.args.at(-1)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});


test("yq fallback updates reach in-place and split files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data.yaml", new TextEncoder().encode("a: null\n"));
  for (const args of [["-s", ".a", ".a |= . // 2", "/data.yaml"], ["-i", ".a |= . // 2", "/data.yaml"]]) {
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs: fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/2.yml")), "a: 2\n");
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/data.yaml")), "a: 2\n");
});
