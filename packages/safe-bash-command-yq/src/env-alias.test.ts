import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./env-alias-cases.json" with {type: "json"};

// Includes reference output captured from Mike yq 4.54.3.
for (const item of cases) test(`yq assigned environment aliases: ${item.args.at(-1)} on ${JSON.stringify(item.env)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: item.env, fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.equal(result.exitCode, item.exitCode);
  assert.equal(stdout, item.stdout);
  if (item.exitCode) assert.ok(stderr.length > 0);
  else assert.equal(stderr, "");
});
