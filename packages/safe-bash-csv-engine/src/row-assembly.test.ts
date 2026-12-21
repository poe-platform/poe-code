import assert from "node:assert/strict";
import { test } from "node:test";
import { CsvBudget, serializeRow, type CsvCell } from "./index.js";

for (const size of [1023, 1024, 1025, 2047, 2048, 2049]) {
  test(`wide row preserves output and exact quotas for ${size} columns`, () => {
    const work = size * 3 - 1;
    const retainedBytes = size * 10 - 2;
    const budget = new CsvBudget({ work, retainedBytes }, new AbortController().signal);
    try {
      assert.equal(serializeRow(Array<string>(size).fill("x"), budget), "x,".repeat(size - 1) + "x\n");
      assert.equal(budget.accounting.work, work);
      assert.equal(budget.accounting.retainedBytes, retainedBytes);
      assert.equal(budget.accounting.peakRetainedBytes, retainedBytes);
    } finally { budget.dispose(); }
  });

  test(`wide row rejects its final allocation at ${size} columns`, () => {
    const budget = new CsvBudget({ retainedBytes: size * 10 - 3 }, new AbortController().signal);
    try {
      assert.throws(() => serializeRow(Array<string>(size).fill("x"), budget), {
        code: "LIMIT", message: "retainedBytes limit exceeded"
      });
      assert.equal(budget.accounting.work, size * 3 - 1);
      assert.equal(budget.accounting.retainedBytes, size * 6 - 2);
    } finally { budget.dispose(); }
  });

  test(`wide row preserves mixed cell spelling at ${size} columns`, () => {
    const cells: CsvCell[] = ["", 'a,"b', "c\r\nd", "文💜", "\ud800", "\udc00", 42, -0, NaN, Infinity, -Infinity];
    const fields = ["", '"a,""b"', '"c\n\nd"', "文💜", "\ud800", "\udc00", "42.0", "-0.0", "nan", "inf", "-inf"];
    const budget = new CsvBudget({}, new AbortController().signal);
    try {
      const row = Array.from({ length: size }, (_, i) => cells[i % cells.length]!);
      const expected = Array.from({ length: size }, (_, i) => fields[i % fields.length]!).join(",") + "\n";
      assert.equal(serializeRow(row, budget), expected);
    } finally { budget.dispose(); }
  });
}

for (const completed of [1023, 1024, 1025, 2047, 2048]) {
  for (const [limits, work, retainedBytes, message] of [
    [{ work: completed * 3 }, completed * 3, completed * 6 + 4, "work limit exceeded"],
    [{ retainedBytes: completed * 6 - 1 }, completed * 3, completed * 6 - 2, "retainedBytes limit exceeded"]
  ] as const) {
    test(`wide row preserves partial charges after ${completed} columns with ${JSON.stringify(limits)}`, () => {
      const budget = new CsvBudget(limits, new AbortController().signal);
      try {
        assert.throws(() => serializeRow(Array<string>(2049).fill("x"), budget), { code: "LIMIT", message });
        assert.equal(budget.accounting.work, work);
        assert.equal(budget.accounting.retainedBytes, retainedBytes);
        assert.equal(budget.accounting.peakRetainedBytes, retainedBytes);
      } finally { budget.dispose(); }
    });
  }

  test(`wide row observes cancellation after ${completed} columns`, () => {
    const controller = new AbortController();
    const reason = new Error("cancel serialization");
    const cells = Array<string>(2049).fill("x");
    Object.defineProperty(cells, completed, { get() { controller.abort(reason); return "x"; } });
    const budget = new CsvBudget({}, controller.signal);
    try {
      assert.throws(() => serializeRow(cells, budget), error => error === reason);
      assert.equal(budget.accounting.work, completed * 3 - 1);
      assert.equal(budget.accounting.retainedBytes, completed * 6 - 2);
    } finally { budget.dispose(); }
  });
}
