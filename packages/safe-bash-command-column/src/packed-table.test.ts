import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createColumnCommand, type ColumnCommandsOptions } from "./index.js";
import { ColumnBudget } from "./internal.js";
import { settings } from "./options.js";
import { PackedRows, tableOutput } from "./table.js";

async function run(input: string, args = ["-t"], options: ColumnCommandsOptions = {}) {
  const stdout: Uint8Array[] = [];
  let stderr = "";
  const context: CommandContext = {
    command: "column", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout.push(bytes); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
  };
  const result = await createColumnCommand(options).execute(context);
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr };
}

test("simple tables preserve ragged, empty and Unicode rows across packed pages", async () => {
  const input = "😀:é:\n\n界::x\nz\n";
  const expected = "😀  é  \n       \n界     x\nz      \n";
  const result = await run(input.repeat(5000), ["-t", "-L", "-s:"]);
  assert.deepEqual(result, { exitCode: 0, stdout: expected.repeat(5000), stderr: "" });
});

test("simple tables retain long cells, normalized tabs and empty fields between chunks", async () => {
  const wide = "界".repeat(33_000);
  const result = await run(`a\tb:${wide}:\n::\n::😀\n`, ["-t", "-s:", "-o|"]);
  assert.deepEqual(result, {
    exitCode: 0, stderr: "",
    stdout: `a       b|${wide}|\n${" ".repeat(9)}|${" ".repeat(66_000)}|\n${" ".repeat(9)}|${" ".repeat(66_000)}|😀\n`,
  });
});

test("empty table results retain their status and do not emit blank rows", async () => {
  assert.deepEqual(await run("\n \t\n", ["-t", "-L"]), { exitCode: 1, stdout: "", stderr: "" });
  assert.deepEqual(await run("\n \t\n"), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await run("::\n", ["-t", "-s:"]), { exitCode: 0, stdout: "    \n", stderr: "" });
});

test("empty cells span metadata pages without allocating text chunks", async () => {
  assert.deepEqual(await run(`${":".repeat(9000)}\n::\n`, ["-t", "-s:", "-o", ""]), {
    exitCode: 0, stdout: "\n\n", stderr: "",
  });
});

test("packed tables preserve retention limits and admitted work and output prefixes", async () => {
  const input = "x 100\ny 200\n";
  for (const [limits, prefix, label] of [
    [{ maxRetainedBytes: 383 }, "", "retention"],
    [{ maxSteps: 40 }, "x", "work"],
    [{ maxSteps: 46 }, "x  100\ny  200", "work"],
    [{ maxOutputBytes: 8 }, "x  100\ny", "output"],
  ] as const) {
    assert.deepEqual(await run(input, ["-t"], { limits }), {
      exitCode: 1, stdout: prefix, stderr: `column: EFBIG: column ${label} limit exceeded\n`,
    });
  }
  assert.deepEqual(await run(input, ["-t"], { limits: { maxRetainedBytes: 384, maxSteps: 47, maxOutputBytes: 14 } }), {
    exitCode: 0, stdout: "x  100\ny  200\n", stderr: "",
  });
});

test("table output replays packed rows lazily with first-row and tail padding", async () => {
  let stdout = "";
  const context = { signal: new AbortController().signal, args: [], stdout: {
    async write(bytes: Uint8Array) { stdout += Buffer.from(bytes).toString(); },
  } } as unknown as CommandContext;
  const budget = new ColumnBudget(context, settings({}));
  const rows = new PackedRows(budget);
  rows.push([{ text: "a", width: 1 }, { text: "界", width: 2 }]);
  rows.push([]);
  rows.push([{ text: "b", width: 1 }]);
  await tableOutput(rows, [2, 2], "|", budget);
  assert.equal(stdout, "a |界\n  |\nb |\n");
  assert.equal(rows.length, 3);
});

test("packed rows reject unrepresentable metadata and preserve cancellation reasons", () => {
  const controller = new AbortController();
  const budget = new ColumnBudget({ signal: controller.signal, args: [] } as unknown as CommandContext, settings({}));
  const rows = new PackedRows(budget);
  assert.throws(() => rows.push([{ text: "x", width: 2 ** 32 }]), /packed metadata limit/);
  const valid = new PackedRows(budget);
  valid.push([{ text: "x", width: 1 }]);
  const reason = new Error("packed replay cancelled");
  controller.abort(reason);
  assert.throws(() => valid[Symbol.iterator]().next(), error => error === reason);
  assert.throws(() => valid.push([]), error => error === reason);
});
