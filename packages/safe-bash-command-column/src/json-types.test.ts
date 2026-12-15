import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createColumnCommand, type ColumnCommandsOptions } from "./index.js";

async function run(args: readonly string[], input = "", options: ColumnCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createColumnCommand(options).execute({
    command: "column", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...overrides,
  });
  return { ...result, stdout, stderr };
}

// util-linux 2.39.3 libsmartcols print_json_data contract: numbers are raw,
// booleans inspect the first character, and arrays without custom wrapping
// contain one string (including array-number).
for (const [type, input, value] of [
  ["number", "9007199254740993", "9007199254740993"],
  ["number", "-1.25e2", "-1.25e2"],
  ["string", "42", '"42"'],
  ["boolean", "yes", "true"],
  ["boolean", "false", "true"],
  ["boolean", "No", "false"],
  ["boolean", "0.5", "false"],
  ["array-string", "a b", '[\n             "a b"\n         ]'],
  ["array-number", "42", '[\n             "42"\n         ]'],
] as const) {
  test(`column JSON ${type}: ${input}`, async () => {
    assert.deepEqual(await run(["-J", "-s", ":", "-C", `name=A,json=${type}`], input + "\n"), {
      exitCode: 0, stderr: "", stdout: `{\n   "table": [\n      {\n         "a": ${value}\n      }\n   ]\n}\n`,
    });
  });
}

test("typed JSON follows reordered columns and preserves empty and default values", async () => {
  const result = await run(["-J", "-s:", "-C", "name=A,json=number", "-C", "name=B,json=boolean", "-C", "name=C,json=array-string", "-C", "name=D", "-O", "D,C,B,A"], ":::text\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), { table: [{ d: "text", c: [null], b: false, a: null }] });
});

test("JSON definitions preserve text mode and output limits", async () => {
  assert.deepEqual(await run(["-t", "-C", "name=A,json=number"], "42\n"), { exitCode: 0, stdout: "A\n42\n", stderr: "" });
  const limited = await run(["-J", "-C", "name=A,json=array-string"], "42\n", { limits: { maxOutputBytes: 20 } });
  assert.equal(limited.exitCode, 1);
  assert.ok(limited.stderr.includes("output"));
  assert.ok(limited.stdout.length <= 20);
  const invalid = await run(["-J", "-C", "name=A,json=object"], "42\n");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
});
