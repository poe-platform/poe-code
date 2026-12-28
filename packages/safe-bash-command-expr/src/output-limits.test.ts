import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createExprCommand } from "./index.js";

async function run(args: string[], maxOutputBytes: number) {
  const values = createCommandArguments(args);
  const stdout: number[] = [], stderr: number[] = [];
  const result = await createExprCommand({ limits: { maxOutputBytes } }).execute({
    command: "expr", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(...bytes); } },
    stderr: { async write(bytes) { stderr.push(...bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout, stderr };
}

for (const maxOutputBytes of [1, 8]) {
  for (const [name, args] of [
    ["result", ["x".repeat(maxOutputBytes)]],
    ["division-by-zero diagnostic", ["1", "/", "0"]],
    ["help", ["--help"]],
    ["abbreviated help", ["--he"]],
    ["abbreviated version", ["--ver"]],
  ] as const) {
    test(`expr bounds ${name} overflow diagnostics to ${maxOutputBytes} bytes`, async () => {
      const result = await run([...args], maxOutputBytes);
      assert.equal(result.exitCode, 3);
      assert.deepEqual(result.stdout, []);
      assert.ok(result.stderr.length <= maxOutputBytes, `${result.stderr.length} diagnostic bytes`);
    });
  }
}

test("expr preserves an exact-fit output-limit diagnostic", async () => {
  const result = await run(["--help"], 34);
  assert.equal(result.exitCode, 3);
  assert.deepEqual(result.stdout, []);
  assert.equal(new TextDecoder().decode(Uint8Array.from(result.stderr)), "expr: output bytes limit exceeded\n");
});

test("expr permits an exact-fit successful result", async () => {
  assert.deepEqual(await run(["x"], 2), { exitCode: 0, stdout: [120, 10], stderr: [] });
});
