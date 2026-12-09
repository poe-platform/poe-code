import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand, type YqLimits } from "./index.js";
import cases from "./toml-numbers-cases.json" with { type: "json" };

async function run(input: string, expression = ".", limits: Partial<YqLimits> = {}) {
  let stdout = "", stderr = "";
  const result = await createYqCommand({ limits }).execute({
    command: "yq", ...createCommandArguments(["-p=toml", "-ojson", "-I0", expression]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return [result.exitCode, stdout, stderr];
}

// Byte expectations captured from Mike yq 4.54.3.
for (const [input, expression, expected] of cases) test(`TOML numbers: ${expression} on ${input!.trim()}`, async () => {
  assert.deepEqual(await run(input!, expression!), [0, expected, ""]);
});

for (const [limits, input, name] of [
  [{ maxOutputBytes: 10 }, "id = 1.20000", "maxOutputBytes"],
  [{ maxScalarBytes: 4 }, "id = 1.20000", "maxScalarBytes"],
  [{ maxParserNodes: 3 }, "id = [1.20, 1e3]", "maxParserNodes"],
  [{ maxDepth: 2 }, "id = [[[1.20]]]", "maxDepth"],
  [{ maxDocumentBytes: 4 }, "id = 1.20", "maxDocumentBytes"],
  [{ maxSteps: 5 }, "id = 1.20", "maxSteps"],
] as const) test(`TOML numeric preservation respects ${name}`, async () => {
  const [status, stdout, stderr] = await run(input, ".", limits);
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.ok(String(stderr).includes(name), String(stderr));
});

for (const value of ["9223372036854775808", "-9223372036854775809", "0x8000000000000000", "1e999"]) test(`TOML numbers reject overflow ${value}`, async () => {
  const [status, stdout] = await run(`id = ${value}`);
  assert.equal(status, 1);
  assert.equal(stdout, "");
});
