import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import type { MikeLimits } from "./native-work.js";
import fixture from "./omit-cases.json" with { type: "json" };

async function run(args: string[], input: string, limits: Partial<MikeLimits> = {}) {
  let stdout = "", stderr = "";
  const result = await createYqCommand({ limits }).execute({
    command: "yq", ...createCommandArguments(args), cwd: "/work", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// Expected results captured from Mike yq 4.54.3.
for (const item of fixture.cases) test(`yq omit: ${item.args.at(-1)} on ${JSON.stringify(item.input)}`, async () => {
  const result = await run(item.args, item.input);
  assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout]);
  if (item.stderr !== undefined) assert.equal(result.stderr, item.stderr);
  else assert.match(result.stderr, /^Error: /u);
});

test("yq omit bounds key comparisons", async () => {
  const input = JSON.stringify(Object.fromEntries(Array.from({ length: 40 }, (_, index) => ["x".repeat(100) + index, index])));
  const limits = { maxSteps: 50000 };
  assert.equal((await run(["."], input, limits)).exitCode, 0);
  const result = await run([`omit(${JSON.stringify(Array.from({ length: 40 }, (_, index) => `missing${index}`))})`], input, limits);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maxSteps/u);
});
