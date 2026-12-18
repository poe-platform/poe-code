import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createColumnCommand, type ColumnCommandsOptions } from "./index.js";

async function run(args: readonly string[], input = "a b c\n", options: ColumnCommandsOptions = {}) {
  let stdout = "", stderr = "";
  const result = await createColumnCommand(options).execute({
    command: "column", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// util-linux 2.39.3 applies each hide before resolving the next last-visible column.
for (const [selectors, stdout] of [
  [["-H", "3,-1"], "A\na\n"],
  [["-H", "3,2"], "A\na\n"],
  [["-H", "-1"], "A  B\na  b\n"],
  [["-H", "3,-1,-1"], "\n\n"],
  [["-H", "C,-1"], "A\na\n"],
  [["-H", "2-3,-1"], "\n\n"],
  [["-H", "3", "-H", "-1"], "A\na\n"],
  [["-H", "3,3,-1"], "A\na\n"],
  [["-H", "3", "-O", "-1,1"], "B  A\nb  a\n"],
] as const) {
  test(`column resolves hidden columns in order: ${selectors.join(" ")}`, async () => {
    assert.deepEqual(await run(["-t", "-N", "A,B,C", ...selectors]), { exitCode: 0, stdout, stderr: "" });
  });
}

test("column resolves last-visible after unnamed and predefined hidden columns", async () => {
  for (const args of [
    ["-N", "A", "-H", "-,-1"],
    ["-C", "name=A", "-C", "name=B,hidden", "-C", "name=C,hidden", "-H", "-1"],
  ]) {
    assert.deepEqual(await run(["-t", ...args]), { exitCode: 0, stdout: "\n\n", stderr: "" });
  }
});

test("column rejects last-visible when no columns remain", async () => {
  assert.deepEqual(await run(["-t", "-H", "3,-1,-1,-1"]), {
    exitCode: 1, stdout: "", stderr: "column: EINVAL: undefined column name '-1'\n",
  });
});

test("column bounds repeated last-visible selectors by the actual field count", async () => {
  const count = 128;
  const input = Array.from({ length: count }, () => "x").join(" ") + "\n";
  const args = ["-t", "-H", ["65-1000000000", ...Array.from({ length: 64 }, () => "-1")].join(",")];
  assert.deepEqual(await run(args, input, { limits: { maxFields: count, maxSteps: count * 20 } }), {
    exitCode: 0, stdout: "\n", stderr: "",
  });
  for (const [limits, diagnostic] of [
    [{ maxFields: count - 1 }, "fields per row limit"],
    [{ maxSteps: count }, "work limit"],
  ] as const) {
    const result = await run(args, input, { limits });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
  }
});
