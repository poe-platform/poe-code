import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./comment-edit-cases.json" with {type: "json"};

// Expected output captured from Mike yq 4.53.3.
for (const item of cases) {
  test(`yq comment metadata: ${item.args.join(" ")} on ${JSON.stringify(item.input)}`, async () => {
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(item.input), signal: new AbortController().signal,
      stdout: {async write(bytes: Uint8Array) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}},
      ...createCommandArguments(item.args),
    });
    assert.deepEqual([result.exitCode, stdout, stderr], item.expected);
  });
}

for (const maxOutputBytes of [16, 1024]) test(`comment edits commit in place only within the output budget ${maxOutputBytes}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const source = "a: 1 # old\n";
  await writeFuseFile(fs, "/data.yaml", new TextEncoder().encode(source));
  let stdout = "", stderr = "";
  const result = await createYqCommand({ limits: { maxOutputBytes } }).execute({
    command: "yq", cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    ...createCommandArguments(["-i", '.a line_comment = "a longer annotation"', "/data.yaml"]),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  const limited = maxOutputBytes === 16;
  assert.deepEqual([result.exitCode, stdout, stderr], [limited ? 1 : 0, "", limited ? "Error: yq limit exceeded: maxOutputBytes\n" : ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/data.yaml")), limited ? source : "a: 1 # a longer annotation\n");
});
