import assert from "node:assert/strict";
import { test, vi } from "vitest";
import type { InvocationContext } from "./engine.js";
import { defaultLimits } from "./engine.js";
import { Runtime } from "./runtime.js";
import type { CsvCell } from "./csv.js";
import { csvclean } from "./commands/csvclean.js";
import * as inputCells from "./operations/input-cells.js";

function fixture(rows: CsvCell[][], separator: string, overrides: Partial<InvocationContext> = {}) {
  let stdout = "";
  const context: InvocationContext = {
    cwd: "/", fs: { readFile: async () => { throw new Error("unexpected read"); }, writeFile: async () => { throw new Error("unexpected write"); } },
    stdin: (async function* () {})(), stdinIsDefault: false,
    stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async () => { throw new Error("unexpected diagnostic"); } },
    terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 },
    env: {}, codecs: [], compression: [], databases: [],
    locale: { profile: "C", timezone: "UTC", formatNumber: String }, clock: { now: () => 0 },
    limits: defaultLimits, signal: new AbortController().signal, registerCleanup: () => {}, ...overrides
  };
  const runtime = new Runtime(context, csvclean, { join_short_rows: true, omit_error_rows: true, separator });
  vi.spyOn(runtime, "records").mockImplementation(async function* () {
    for (const [index, cells] of rows.entries()) yield { cells, line: index + 1 };
  });
  const step = vi.spyOn(runtime, "step");
  const retain = vi.spyOn(runtime, "retain");
  return { runtime, step, retain, output: () => stdout };
}

for (const count of [4, 8, 16]) test(`csvclean does not reconstruct ${count} incomplete short rows`, async () => {
  const f = fixture([["a", "b"], ...Array.from({ length: count }, () => ["xxxxxxxx"])], "|".repeat(64), {
    limits: { ...defaultLimits, maxRetainedBytes: 8 + count * 96 }
  });
  const convert = vi.spyOn(inputCells, "inputWriteCell");
  try {
    assert.equal(await csvclean.execute(f.runtime), 0);
    assert.equal(f.output(), "a,b\n");
    assert.equal(convert.mock.calls.filter(([cell]) => cell === "xxxxxxxx").length, 0);
    assert.equal(f.retain.mock.calls.reduce((sum, [bytes]) => sum + bytes, 0), 8 + count * 96);
  } finally { convert.mockRestore(); await f.runtime.close(); }
});

test("csvclean refuses merged storage before converting join fragments", async () => {
  // Header output plus the two retained original rows leaves no reconstruction budget.
  const f = fixture([["a", "b", "c"], ["x", "y"], ["z", "w"]], "|".repeat(64), {
    limits: { ...defaultLimits, maxRetainedBytes: 212 }
  });
  const convert = vi.spyOn(inputCells, "inputWriteCell");
  try {
    await assert.rejects(csvclean.execute(f.runtime), /retained byte budget exceeded/);
    assert.equal(convert.mock.calls.some(([cell]) => cell === "z"), false);
    assert.equal(f.output(), "a,b,c\n");
  } finally { convert.mockRestore(); await f.runtime.close(); }
});

test("csvclean join work grows linearly and accounts for cell and separator length", async () => {
  for (const complete of [false, true]) {
    const totals: number[] = [];
    for (const width of [8, 128]) for (const separatorLength of [1, 64]) {
      const counts: number[] = [];
      for (const count of [4, 8, 16]) {
        const rows = Array.from({ length: count }, () => ["x".repeat(width)]);
        const f = fixture(complete ? [["a", "b", "c"], ["start", "left"], ...rows, ["right", "end"]] : [["a", "b"], ...rows], "|".repeat(separatorLength));
        let beforeOutput = 0;
        const row = f.runtime.row.bind(f.runtime);
        vi.spyOn(f.runtime, "row").mockImplementation(async cells => {
          beforeOutput = f.step.mock.calls.reduce((sum, [units]) => sum + (units ?? 1), 0);
          await row(cells);
        });
        try {
          assert.equal(await csvclean.execute(f.runtime), 0);
          counts.push(complete ? beforeOutput : f.step.mock.calls.reduce((sum, [units]) => sum + (units ?? 1), 0));
        } finally { await f.runtime.close(); }
      }
      assert.ok(counts[2]! <= counts[1]! * 2, `nonlinear join work: ${counts}`);
      totals.push(counts[2]!);
    }
    if (complete) {
      assert.ok(totals[1]! > totals[0]!, "separator expansion must consume work");
      assert.ok(totals[2]! > totals[0]!, "longer cells must consume work");
    }
  }
});

test("csvclean checks cancellation before reconstructing admitted joins", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel join");
  const f = fixture([["a", "b", "c"], ["x", "y"], ["z", "w"]], "|", { signal: controller.signal });
  const retain = Runtime.prototype.retain.bind(f.runtime);
  let admissions = 0;
  f.retain.mockImplementation(bytes => {
    retain(bytes);
    if (++admissions === 4) controller.abort(reason);
  });
  const convert = vi.spyOn(inputCells, "inputWriteCell");
  try {
    await assert.rejects(csvclean.execute(f.runtime), error => error === reason);
    assert.equal(convert.mock.calls.some(([cell]) => cell === "z"), false);
  } finally { convert.mockRestore(); await f.runtime.close(); }
});

for (const separator of ["|", "💠".repeat(64)]) test(`csvclean admits separator expansion before joining (${separator.length} units)`, async () => {
  const rows = [["a", "b", "c"], ["x", "y"], ["z", "w"]];
  const f = fixture(rows, separator, { limits: { ...defaultLimits, maxRetainedBytes: 365 } });
  const join = vi.spyOn(Array.prototype, "join");
  try {
    await assert.rejects(csvclean.execute(f.runtime), /retained byte budget exceeded/);
    assert.equal(join.mock.calls.some(([value]) => value === separator), false);
  } finally { join.mockRestore(); await f.runtime.close(); }
});

for (const left of [[], [null], [1]]) test(`csvclean preserves invalid pending join boundaries: ${JSON.stringify(left)}`, async () => {
  const f = fixture([["a", "b"], left, ["next"]], "|");
  try {
    await assert.rejects(csvclean.execute(f.runtime), left.length ? /unsupported operand type/ : /list index out of range/);
  } finally { await f.runtime.close(); }
});

test("csvclean preserves empty, null, and numeric continuation cells", async () => {
  const f = fixture([["a", "b", "c"], ["left", "x"], [], [null], [2], ["right", 3]], "|");
  try {
    assert.equal(await csvclean.execute(f.runtime), 0);
    assert.equal(f.output(), "a,b,c\nleft,x||None|2.0|right,3.0\n");
  } finally { await f.runtime.close(); }
});
