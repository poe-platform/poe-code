import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./empty-sequence-comments-cases.json" with {type: "json"};

async function run(args: string[], input: string, fs = createMemoryFuseFileSystem()) {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  return [result.exitCode, stdout, stderr] as const;
}

// Identity output captured from Mike yq 4.54.3.
for (const {input, output} of cases) test(`empty sequence comments: ${JSON.stringify(input)}`, async () => {
  assert.deepEqual(await run(["."], input), [0, output, ""]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.yml", new TextEncoder().encode(input));
  assert.deepEqual(await run(["-i", ".", "/doc.yml"], "", fs), [0, "", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/doc.yml")), output);
});
