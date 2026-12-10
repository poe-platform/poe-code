import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import namedCases from "./named-regex-cases.json" with { type: "json" };
import argumentCases from "./regex-argument-cases.json" with { type: "json" };
import classCases from "./character-class-cases.json" with { type: "json" };
import syntaxCases from "./regex-syntax-cases.json" with { type: "json" };
import testCases from "./test-regex-cases.json" with { type: "json" };
const cases = [...testCases.cases, ...namedCases, ...argumentCases.cases, ...classCases.cases, ...syntaxCases.cases];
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

for (const item of cases) test(`yq named regex: ${item.name}`, async () => {
  const result = await run(item.args, item.input);
  assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout]);
  if ("stderr" in item) assert.equal(result.stderr, item.stderr);
  else if (item.exitCode) assert.match(result.stderr, /^Error: /u);
  else assert.equal(result.stderr, "");
});

test("yq named regex enforces search and output budgets", async () => {
  for (const [expression, input, limits, diagnostic] of [
    ['test("(?P<x>a+)+b")', "a".repeat(20), {maxSteps: 1000}, /maxSteps/u],
    ['match("(?P<x>a)"; "g")', "a".repeat(1000), {maxSteps: 5000}, /maxSteps/u],
    ['match("(?P<x>a)"; "g")', "a".repeat(100), {maxNodes: 30}, /maxNodes/u],
    ['match("(?P<x>a+)+b")', "a".repeat(20), {maxSteps: 1000}, /maxSteps/u],
    ['match("[\\\\pL]"; "g")', "é".repeat(100), {maxSteps: 100}, /maxSteps/u],
    ['match("\\\\pL"; "g")', "é".repeat(100), {maxNodes: 30}, /maxNodes/u],
  ] as const) {
    const result = await run([expression], input, limits);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, diagnostic);
  }
});
