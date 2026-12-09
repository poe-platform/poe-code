import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import fixture from "./delete-duplicate-cases.json" with { type: "json" };

async function run(args: string[], input: string) {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(args), cwd: "/work", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// Expected output captured from native yq 4.54.3.
for (const item of fixture.cases) test(`yq duplicate-key deletion: ${item.name}`, async () => {
  const result = await run(item.args, item.input);
  assert.deepEqual(result, { exitCode: item.exitCode, stdout: item.stdout, stderr: item.stderr });
});

// Rust duplicate lookup is covered separately; this checks the TS selected value.
test("yq deletes all duplicates when the final value matches select", async () => {
  assert.deepEqual(await run(["-o=json", "-I=0", "del(.[] | select(. == 2))"], "{a: 1, a: 2, keep: 3}"), {
    exitCode: 0, stdout: '{"keep":3}\n', stderr: "",
  });
});
