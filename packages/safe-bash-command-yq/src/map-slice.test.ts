import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./map-slice-cases.json" with {type: "json"};

// Expected values and presentation captured from Mike yq 4.54.3.
for (const item of cases) test(`yq mapping slice: ${item.args.at(-1)} on ${JSON.stringify(item.input)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});

test("yq mapping slice limits preserve saved input", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = `${JSON.stringify(Object.fromEntries(Array.from({length: 20}, (_, i) => [`key${i}`, "x".repeat(80)])))}\n`;
  await writeFuseFile(fs, "/data.yaml", new TextEncoder().encode(input));
  let stdout = "", stderr = "";
  const result = await createYqCommand({limits: {maxNodes: 1500}}).execute({
    command: "yq", ...createCommandArguments(["-i", `[(${Array(50).fill(".").join(",")}) | .[0:40]]`, "/data.yaml"]),
    cwd: "/", env: {}, fs: fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /maxNodes/u);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/data.yaml")), input);
});
