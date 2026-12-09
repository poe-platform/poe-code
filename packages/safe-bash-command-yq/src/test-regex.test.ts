import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import fixture from "./test-regex-cases.json" with { type: "json" };

async function run(args: string[], input: string, maxSteps?: number) {
  let stdout = "", stderr = "";
  const result = await createYqCommand(maxSteps === undefined ? {} : { limits: { maxSteps } }).execute({
    command: "yq", ...createCommandArguments(args), cwd: "/work", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// Native test audit and boolean equivalents of native match argument cases.
for (const item of fixture.cases) test(`yq test: ${item.args.at(-1)} on ${JSON.stringify(item.input)}`, async () => {
  const result = await run(item.args, item.input);
  assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout]);
  if (item.stderr !== undefined) assert.equal(result.stderr, item.stderr);
  else assert.match(result.stderr, /^Error: /u);
});

test("yq test retains its work limit", async () => {
  const result = await run(['test("a{1,1000}")'], '"' + "a".repeat(1000) + '"', 100);
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /maxSteps/u);
});
