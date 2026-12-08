import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./string-repeat-cases.json" with {type: "json"};

// Expected output captured from Mike yq 4.54.3, including integer string repetition and float rejection.
for (const item of cases) test(`yq string repetition: ${item.args.at(-1)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!, stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});

for (const [expression, limits, expected] of [
  ['"é" * 3', {maxScalarBytes: 6}, [0, "ééé\n", ""]],
  ['"é" * 3', {maxScalarBytes: 5}, [1, "", "Error: yq limit exceeded: maxScalarBytes\n"]],
  ['"ab" * 10000', {maxSteps: 1000}, [1, "", "Error: yq limit exceeded: maxSteps\n"]],
] as const) test(`yq repetition checks limits for ${expression}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand({limits}).execute({
    command: "yq", ...createCommandArguments(["-n", "--", expression]),
    cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], expected);
});

test("yq string repetition yields before allocating the result", async () => {
  const {Evaluator} = await import("./evaluate.js");
  const {loadYaml} = await import("./nodes.js");
  const {NativeWork, limitsFor} = await import("./native-work.js");
  const yaml = await loadYaml();
  const controller = new AbortController();
  const reason = new Error("cancel repetition");
  const work = new NativeWork({
    command: "yq", ...createCommandArguments([]), cwd: "/", env: {},
    fs: createMemoryFileSystem().fuse!, stdin: toByteSource(""), signal: controller.signal,
    stdout: {async write() {assert.fail("unexpected output");}},
    stderr: {async write() {assert.fail("unexpected error output");}},
  }, limitsFor());
  try {
    const document = {doc: new yaml.Document(), filename: "", fileIndex: 0, documentIndex: 0, format: "yaml" as const};
    const result = new Evaluator(yaml, work).binary("*", {node: new yaml.Scalar("é"), document}, {node: new yaml.Scalar(10000n), document});
    const cancelled = assert.rejects(result, error => error === reason);
    controller.abort(reason);
    await cancelled;
  } finally {await work.close();}
});
