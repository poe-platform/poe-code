import assert from "node:assert/strict";
import { test } from "node:test";
import { CsvBudget, CsvParser, serializeRow } from "./index.js";

const encoder = new TextEncoder();

for (const size of [0, 1, 2047, 2048, 2049, 4096, 65537]) {
  test(`retained fields preserve ${size} characters across assembly and byte boundaries`, () => {
    const field = "a".repeat(size) + '😀é,"\r\nend';
    const quoted = field.replaceAll('"', '""');
    const bytes = encoder.encode('\ufeff"' + quoted + '",\r\n"' + quoted);
    for (const chunkSize of [1, 4093]) {
      const budget = new CsvBudget({}, new AbortController().signal);
      const parser = new CsvParser({}, budget);
      const rows = [];
      try {
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          rows.push(...parser.push(bytes.subarray(offset, offset + chunkSize)));
        }
        rows.push(...parser.end());
        assert.deepEqual(rows, [
          { cells: [field, ""], line: 2 },
          { cells: [field], line: 4 }
        ]);
        const pushes = Math.ceil(bytes.length / chunkSize);
        assert.equal(budget.accounting.inputBytes, bytes.length);
        assert.equal(budget.accounting.decodedBytes, (quoted.length * 2 + 6) * 2);
        assert.equal(budget.accounting.retainedBytes, bytes.length * 2 + pushes * 8 + field.length * 4 + 224);
      } finally {
        parser.dispose();
        budget.dispose();
      }
    }
  });
}

test("empty fields, quoted EOF and escaped EOF finish pending text", () => {
  for (const [input, cells] of [
    ["", []], ['"', [[""]]], ['""', [[""]]], [",", [["", ""]]],
    ["tail", [["tail"]]], ["tail\\", [["tail\n"]]]
  ] as const) {
    const budget = new CsvBudget({}, new AbortController().signal);
    const parser = new CsvParser({ escape: "\\" }, budget);
    try {
      assert.deepEqual([...parser.push(encoder.encode(input)), ...parser.end()].map(row => row.cells), cells);
    } finally { parser.dispose(); budget.dispose(); }
  }
});

test("streaming fragments and accounting stay identical to retained fields", () => {
  const first = "a".repeat(2047) + "😀";
  const second = "z".repeat(2048);
  const bytes = encoder.encode(first + second + "\r\n");
  const retainedBudget = new CsvBudget({}, new AbortController().signal);
  const eventBudget = new CsvBudget({}, new AbortController().signal);
  const events: (string | number)[] = [];
  const retained = new CsvParser({}, retainedBudget);
  const streamed = new CsvParser({}, eventBudget, {
    text(value) { events.push(value); },
    field() { events.push("field"); },
    row(line) { events.push(line); }
  });
  try {
    assert.deepEqual([...retained.push(bytes), ...retained.end()], [{ cells: [first + second], line: 1 }]);
    assert.deepEqual([...streamed.push(bytes), ...streamed.end()], []);
    assert.deepEqual(events, [first, second, "field", 1]);
    assert.deepEqual(eventBudget.accounting, retainedBudget.accounting);
  } finally {
    retained.dispose(); streamed.dispose(); retainedBudget.dispose(); eventBudget.dispose();
  }
});

test("field limits include pending astral text and disposal closes a failed parser", () => {
  for (const size of [2047, 2048, 2049]) {
    const budget = new CsvBudget({ fieldBytes: size * 2 + 2 }, new AbortController().signal);
    const parser = new CsvParser({}, budget);
    try {
      parser.push(encoder.encode("a".repeat(size)));
      assert.throws(() => parser.push(encoder.encode("😀")), { code: "LIMIT", message: "Field byte limit exceeded" });
      parser.dispose();
      assert.throws(() => parser.end(), { code: "INPUT", message: "CSV parser is closed" });
    } finally { parser.dispose(); budget.dispose(); }
  }
});

test("serialization preserves CR normalization, doubled quotes, surrogates and exact accounting", () => {
  const budget = new CsvBudget({}, new AbortController().signal);
  try {
    assert.equal(serializeRow(['a\r\n"😀,\ud800'], budget), '"a\n\n""😀,\ud800"\n');
    assert.equal(budget.accounting.work, 19);
    assert.equal(budget.accounting.retainedBytes, 64);
    assert.equal(budget.accounting.peakRetainedBytes, 64);
  } finally { budget.dispose(); }
});

for (const [limits, work, retainedBytes, message] of [
  [{ work: 7 }, 7, 16, "work limit exceeded"],
  [{ work: 18 }, 8, 40, "work limit exceeded"],
  [{ retainedBytes: 15 }, 7, 14, "retainedBytes limit exceeded"],
  [{ retainedBytes: 39 }, 8, 18, "retainedBytes limit exceeded"],
  [{ retainedBytes: 63 }, 19, 40, "retainedBytes limit exceeded"]
] as const) {
  test(`serialization preserves charges before ${JSON.stringify(limits)} rejects output`, () => {
    const budget = new CsvBudget(limits, new AbortController().signal);
    try {
      assert.throws(() => serializeRow(['a\r\n"😀,\ud800'], budget), { code: "LIMIT", message });
      assert.equal(budget.accounting.work, work);
      assert.equal(budget.accounting.retainedBytes, retainedBytes);
    } finally { budget.dispose(); }
  });
}
