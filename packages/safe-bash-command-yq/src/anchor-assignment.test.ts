import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./anchor-assignment-cases.json" with {type: "json"};

// Expected output captured from Mike yq 4.54.3.
for (const item of cases) {
  test(`yq anchor assignment: ${item.args.join(" ")} on ${JSON.stringify(item.input)}`, async () => {
    let stdout = "", stderr = "";
    const result = await createYqCommand().execute({
      command: "yq", cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(item.input), signal: new AbortController().signal,
      stdout: {async write(bytes: Uint8Array) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}},
      ...createCommandArguments(item.args),
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
  });
}
