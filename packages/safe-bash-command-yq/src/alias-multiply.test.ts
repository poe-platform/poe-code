import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./alias-multiply-cases.json" with {type: "json"};

// Expected values and presentation captured from Mike yq 4.54.3.
for (const item of cases) for (const saved of [false, true]) test(`yq alias multiplication: ${item.args.at(-1)} on ${item.input.trim()} (saved: ${saved})`, async () => {
  const fs = createMemoryFileSystem();
  if (saved) await fs.writeFile("/data.yaml", new TextEncoder().encode(item.input));
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(saved ? ["-i", ...item.args, "/data.yaml"] : item.args),
    cwd: "/", env: {}, fs, stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, saved ? "" : item.stdout, item.stderr]);
  if (saved) assert.equal(new TextDecoder().decode(await fs.readFile("/data.yaml")), item.exitCode ? item.input : item.stdout);
});
