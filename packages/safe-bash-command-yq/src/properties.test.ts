import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "safe-bash-contracts/filesystem";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand, type YqLimits } from "./index.js";
import cases from "./properties-cases.json" with { type: "json" };

async function run(input: string, mode: "stdin" | "file" | "inplace" = "stdin", limits: Partial<YqLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    if (mode !== "stdin") await writeFuseFile(fs, "/input.props", new TextEncoder().encode(input));
    const args = ["-p=props", "-o=json", "-I=0", ".", mode === "stdin" ? "-" : "/input.props"];
    if (mode === "inplace") args.unshift("-i");
    const result = await createYqCommand({ limits }).execute({
      command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      stdin: toByteSource(mode === "stdin" ? input : ""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    const file = mode === "stdin" ? undefined : new TextDecoder().decode(await readFuseFile(fs, "/input.props"));
    return { exitCode: result.exitCode, stdout, stderr, file };
  } finally { await fs.destroy(); }
}

// Recorded with Mike Farah yq 4.54.3; no native executable is needed by tests.
for (const item of cases) test(`properties: ${item.name}`, async () => {
  assert.deepEqual(await run(item.input), { exitCode: 0, stdout: item.stdout, stderr: "", file: undefined });
});

for (const mode of ["file", "inplace"] as const) test(`properties Unicode ${mode}`, async () => {
  const input = "name=caf\\u00e9\n", expected = '{"name":"café"}\n';
  assert.deepEqual(await run(input, mode), {
    exitCode: 0, stdout: mode === "inplace" ? "" : expected, stderr: "",
    file: mode === "inplace" ? expected : input,
  });
});

for (const input of ["a=\\u12\n", "a=\\uZZZZ\n", "a=b\\"]) test(`properties rejects malformed escape ${JSON.stringify(input)}`, async () => {
  const result = await run(input);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /invalid unicode literal|premature EOF/);
});

for (const [input, limits, expected] of [
  ["a\\u002eb=c", { maxDepth: 1 }, "maxDepth"],
  ["a\\u002eb=c", { maxParserNodes: 4 }, "maxParserNodes"],
  ["a=hello\\\n  world", { maxScalarBytes: 5 }, "maxScalarBytes"],
  ["a=x" + "\\\n ".repeat(100), { maxSteps: 30 }, "maxSteps"],
] as const) test(`properties decoding respects ${expected}`, async () => {
  const result = await run(input, "stdin", limits);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes(expected), result.stderr);
});
