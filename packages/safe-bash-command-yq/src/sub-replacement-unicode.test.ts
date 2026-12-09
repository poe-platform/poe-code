import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import type { MikeLimits } from "./native-work.js";
import cases from "./sub-replacement-unicode-cases.json" with { type: "json" };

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

// Raw output captured from Mike yq 4.54.3, covering replacement name code points and categories.
for (const item of cases) test(`yq sub replacement: ${item.name}`, async () => {
  assert.deepEqual(await run(item.args, item.input), {
    exitCode: item.exitCode, stdout: item.stdout, stderr: item.stderr,
  });
});

test("yq sub charges work for astral replacement names", async () => {
  const args = ["-o=json", "-I=0", `sub("a"; "$${"𐐀𝟙".repeat(128)}")`];
  const input = JSON.stringify("a".repeat(16));
  assert.deepEqual(await run(args, input, { maxSteps: 100_000 }), {
    exitCode: 0, stdout: '""\n', stderr: "",
  });
  const result = await run(args, input, { maxSteps: 5000 });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /maxSteps/u);
});
