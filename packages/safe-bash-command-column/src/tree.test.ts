import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createColumnCommand, type ColumnCommandsOptions } from "./index.js";

const tree = ["--tree-id", "1", "--tree-parent", "2", "--tree", "3"];
async function run(input: string, args = tree, options: ColumnCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createColumnCommand(options).execute({
    command: "column", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(input),
    stdout: { async write(bytes) { assert.ok(bytes.length <= 8192); stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } }, ...overrides,
  });
  return { ...result, stdout, stderr };
}

// Recorded example from util-linux v2.39.3 text-utils/column.1.adoc.
for (const [name, input, expected] of [
  ["manual example", "1 0 A\n2 1 AA\n3 1 AB\n4 2 AAA\n5 2 AAB\n", "1  0  A\n2  1  |-AA\n4  2  | |-AAA\n5  2  | `-AAB\n3  1  `-AB\n"],
  ["two rows", "1 0 A\n2 1 AA\n", "1  0  A\n2  1  `-AA\n"],
  ["child before parent", "2 1 AA\n1 0 A\n", "1  0  A\n2  1  `-AA\n"],
  ["roots and missing parents", "2 1 AA\n1 0 A\n3 9 B\n4 3 BB\n", "1  0  A\n2  1  `-AA\n3  9  B\n4  3  `-BB\n"],
  ["self parent", "1 1 A\n2 1 AA\n", "1  1  A\n2  1  `-AA\n"],
  ["cycle", "1 2 A\n2 1 B\n", "1  2  A\n2  1  `-B\n"],
  ["longer cycle", "1 2 A\n2 3 B\n3 1 C\n", "2  3  B\n1  2  `-A\n3  1    `-C\n"],
] as const) {
  test(`tree layout: ${name}`, async () => {
    assert.deepEqual(await run(input), { exitCode: 0, stdout: expected, stderr: "" });
  });
}

test("named and short tree selectors work with hidden ID columns and output ordering", async () => {
  const result = await run("2 1 AA\n1 0 A\n", ["-N", "ID,PARENT,NAME", "-iID", "-pPARENT", "-rNAME", "-H", "ID,PARENT", "-O", "NAME"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "NAME\nA\n`-AA\n", stderr: "" });
});

for (const args of [["--tree", "3"], ["-r3", "-i1"], ["-r3", "-p2"]]) {
  test(`tree requires both relationship selectors: ${args.join(" ")}`, async () => {
    const result = await run("", args);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /--tree-id and --tree-parent are required/);
  });
}

for (const value of ["0", "4", "missing", "1,2", "1-2"]) {
  test(`tree rejects a nonsingular or undefined selector: ${value}`, async () => {
    const result = await run("1 0 A\n", [...tree, "--tree", value]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /column/);
  });
}

for (const [limits, diagnostic] of [
  [{ maxRows: 1 }, "rows"], [{ maxCells: 5 }, "cells"], [{ maxFields: 2 }, "field"],
  [{ maxRetainedBytes: 600 }, "retention"], [{ maxSteps: 40 }, "work"],
  [{ maxWidth: 2 }, "width"], [{ maxOutputBytes: 15 }, "output"],
] as const) {
  test(`tree respects ${diagnostic} limits`, async () => {
    const result = await run("1 0 A\n2 1 AA\n", tree, { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
  });
}

test("deep trees stop at the configured work budget without recursion", async () => {
  const input = Array.from({ length: 4000 }, (_, index) => `${index + 1} ${index} x\n`).join("");
  const result = await run(input, tree, { limits: { maxSteps: 500_000 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /work limit/);
});

test("tree output awaits bounded writes and stops immediately on cancellation", async () => {
  const controller = new AbortController(), reason = new Error("tree cancelled");
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let writes = 0;
  const pending = run("1 0 A\n2 1 AA\n", tree, {}, { signal: controller.signal, stdout: { async write(bytes) {
    assert.ok(bytes.length <= 8192);
    writes++; entered(); await gate;
  } } });
  const rejection = assert.rejects(pending, error => error === reason);
  await ready;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(writes, 1);
  controller.abort(reason);
  await rejection;
  release();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(writes, 1);
});

test("duplicate IDs and absent cells do not duplicate or lose rows", async () => {
  const result = await run("1 0 A\n1 0 B\n2 1\n", [...tree, "-H1,2"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "A\n`-\nB\n", stderr: "" });
});

test("a hidden tree column still sorts the other columns into tree order", async () => {
  const result = await run("2 1 AA\n1 0 A\n", [...tree, "-H3"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "1  0\n2  1\n", stderr: "" });
});

test("tree bookkeeping consumes retention beyond the input cells", async () => {
  const input = "1 0 A\n2 1 AA\n";
  const options = { limits: { maxRetainedBytes: 600 } };
  assert.equal((await run(input, ["-t"], options)).exitCode, 0);
  assert.match((await run(input, tree, options)).stderr, /retention limit/);
});

test("deep hidden trees complete with linear retained metadata", async () => {
  const input = Array.from({ length: 4000 }, (_, index) => `${index + 1} ${index} x\n`).join("");
  const result = await run(input, [...tree, "-H3"], { limits: { maxSteps: 500_000, maxRetainedBytes: 4_000_000 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.split("\n").length, 4001);
});

test("tree indexing yields to cancellation before emitting output", async () => {
  const { treeRows } = await import("./tree.js");
  const { ColumnBudget } = await import("./internal.js");
  const { settings } = await import("./options.js");
  const controller = new AbortController(), reason = new Error("index cancelled");
  const rows = Array.from({ length: 5000 }, (_, index) => [
    { text: String(index + 1), width: 4 }, { text: String(index), width: 4 }, { text: "x", width: 1 },
  ]);
  const budget = new ColumnBudget({ args: [], signal: controller.signal } as unknown as CommandContext, settings({}));
  const pending = treeRows(rows, 0, 1, 2, true, budget, 0);
  const rejection = assert.rejects(pending, error => error === reason);
  setImmediate(() => controller.abort(reason));
  await rejection;
});
