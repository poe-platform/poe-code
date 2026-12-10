import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./empty-json-cases.json" with {type: "json"};

// Output and metadata captured from Mike yq 4.54.3.
for (const item of cases) test(`yq empty JSON: ${item.args.join(" ")}`, async () => {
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
