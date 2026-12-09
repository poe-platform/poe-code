import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import fixtures from "./character-class-cases.json" with { type: "json" };
import type { MikeLimits } from "./native-work.js";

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

for (const item of fixtures.cases) test(`yq character classes: ${item.name}`, async () => {
  const result = await run(item.args, item.input);
  assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout]);
  assert.equal(result.stderr, item.stderr);
});

test("yq character classes enforces search and output budgets", async () => {
  for (const [expression, input, limits, diagnostic] of [
    ['match("(?P<x>\\\\p{L})"; "g")', "a".repeat(1000), {maxSteps: 5000}, /maxSteps/u],
    ['match("(?P<x>\\\\p{L})"; "g")', "a".repeat(100), {maxNodes: 30}, /maxNodes/u],
    ['match("(?P<x>\\\\p{L}+)+b")', "a".repeat(20), {maxSteps: 1000}, /maxSteps/u],
  ] as const) {
    const result = await run([expression], input, limits);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, diagnostic);
  }
});
