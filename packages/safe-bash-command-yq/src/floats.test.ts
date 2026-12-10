import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import {evalSyncYqPrep} from "./sync.js";
import cases from "./float-cases.json" with {type: "json"};

// Expected bytes captured from Mike yq 4.54.3.
for (const item of cases) test(`yq float: ${item.name}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode ?? 0, item.stdout, item.stderr ?? ""]);
});

test("yq synchronous preparation defers float arithmetic and division", () => {
  for (const [input, expression] of [["a: 1.5\nb: 2\n", ".a * .b"], ['{"a":1.5,"b":2}', ".a * .b"], ["a: 1\nb: 1\n", ".a / .b"]] as const) {
    assert.equal(evalSyncYqPrep(new TextEncoder().encode(input), ["-ojson", expression]), undefined, expression);
  }
});

test("yq JSON overflow preserves the in-place source and emits no partial output", async () => {
  const fs = createMemoryFuseFileSystem();
  const source = "a: 1e308\n";
  await writeFuseFile(fs, "/data.yaml", new TextEncoder().encode(source));
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(["-i", "-ojson", "1, (.a *= .a)", "/data.yaml"]),
    cwd: "/", env: {}, fs: fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [1, "", `Error: ${"json: error calling MarshalJSON for type *yqlib.CandidateNode: ".repeat(2)}json: unsupported value: +Inf\n`]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/data.yaml")), source);
});
