import assert from "node:assert/strict";
import { test } from "node:test";
import { CsvBudget, resolveColumns, selectColumns } from "./index.js";

const budget = (): CsvBudget => new CsvBudget({}, new AbortController().signal);

// Recorded from csvkit 2.2.0 parse_column_identifiers (Python 3.11).
for (const [include, expected] of [
  ["+1", [1]], [" 1 ", [2]], ["0_1", [3]], ["١", [0]],
  ["-0", [6]], ["1,2,1", [0, 1, 0]], ["99-1", []], ["2:-1", []], ["1_0:1", []],
] as const) test(`csvkit selector precedence and ranges: ${include}`, () => {
  assert.deepEqual(resolveColumns({ include }, ["a", "+1", " 1 ", "0_1", "١", "²", "-0"], budget()), expected);
});

test("Python integer forms work without matching names, including range endpoints", () => {
  const headers = ["a", "b", "c"];
  assert.deepEqual(resolveColumns({ include: "+1,0_2,١,２,𝟛,\u00852\u2003" }, headers, budget()), [0, 1, 0, 1, 2, 1]);
  assert.deepEqual(resolveColumns({ include: "٠_١:２" }, headers, budget()), [0, 1]);
  assert.deepEqual(resolveColumns({ include: "٠,１", zero: true }, headers, budget()), [0, 1]);
  assert.deepEqual(resolveColumns({ exclude: "99-1,٠_٢" }, headers, budget()), [0, 2]);
  assert.deepEqual(resolveColumns({ exclude: "+1" }, ["a", "+1"], budget()), [0]);
});

test("digit-only names stay positional and invalid integer syntax stays invalid", () => {
  for (const include of ["²", "①", "1__2", "_1", "1_", "0x1", "1.0", "\ufeff1", "\u001c1", "9".repeat(400)]) {
    assert.throws(() => resolveColumns({ include }, ["a", "b"], budget()), { code: "INPUT" });
  }
  for (const include of ["²", "①", "99", "٩٩"]) {
    assert.throws(() => resolveColumns({ include }, [include], budget()), { code: "INPUT" });
    assert.deepEqual(resolveColumns({ exclude: include }, [include], budget()), [0]);
  }
  for (const include of ["1-99", "0:1", "1__2:1", "2:1__2"])
    assert.throws(() => resolveColumns({ include }, ["a", "b"], budget()), { code: "INPUT" });
});

test("empty ranges compare integers exactly before validating positions", () => {
  for (const include of ["9007199254740993:9007199254740992", `${"9".repeat(400)}:${"8".repeat(400)}`])
    assert.deepEqual(resolveColumns({ include }, ["a"], budget()), []);
  assert.throws(() => resolveColumns({ include: "1:9999999999999999999999999" }, ["a"], budget()), { code: "INPUT" });
});

test("range endpoints remain numeric even when signed headers match", () => {
  assert.deepEqual(resolveColumns({ include: "+1:+2" }, ["a", "+1", "+2"], budget()), [0, 1]);
  assert.deepEqual(selectColumns("١,+1", ["line_numbers", "a", "+1"], false, budget(), undefined, 1), [1, 2]);
});

test("selector changes preserve work, retained storage and cancellation limits", () => {
  for (const limits of [{ work: 1 }, { retainedBytes: 1 }]) {
    assert.throws(() => resolveColumns({ include: "٠_١:２" }, ["a", "b"], new CsvBudget(limits, new AbortController().signal)), { code: "LIMIT" });
  }
  const controller = new AbortController();
  controller.abort(false);
  assert.throws(() => resolveColumns({ include: "+1" }, ["a", "+1"], new CsvBudget({}, controller.signal)), error => error === false);
});
