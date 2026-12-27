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

for (const [limits, dialect, work, retainedBytes, fragments, message] of [
  [{ fieldBytes: 4094 }, {}, 6149, 8208, [], "Field byte limit exceeded"],
  [{ fieldBytes: 4096 }, {}, 6149, 8208, [], "Field byte limit exceeded"],
  [{ fieldBytes: 4098 }, {}, 6152, 8212, [2049], "Field byte limit exceeded"],
  [{}, { fieldCharacters: 2047 }, 6149, 8208, [], "Field character limit exceeded"],
  [{}, { fieldCharacters: 2048 }, 6152, 8212, [2049], "Field character limit exceeded"],
  [{ work: 6153 }, {}, 6153, 8214, [2049], "work limit exceeded"],
  [{ work: 6154 }, {}, 6154, 8214, [2049], "work limit exceeded"],
  [{ retainedBytes: 8210 }, {}, 6151, 8208, [], "retainedBytes limit exceeded"],
  [{ retainedBytes: 8211 }, {}, 6151, 8208, [], "retainedBytes limit exceeded"],
  [{ retainedBytes: 8212 }, {}, 6153, 8212, [2049], "retainedBytes limit exceeded"]
] as const) {
  test(`field assembly preserves charges and fragments before ${JSON.stringify({ limits, dialect })} rejects text`, () => {
    for (const streamed of [false, true]) {
      const budget = new CsvBudget(limits, new AbortController().signal);
      const events: number[] = [];
      const parser = new CsvParser(dialect, budget, streamed ? {
        text(value) { events.push(value.length); },
        field() { assert.fail("field after failed append"); },
        row() { assert.fail("row after failed append"); }
      } : undefined);
      try {
        assert.throws(() => parser.push(encoder.encode("a".repeat(2047) + "😀bc")), { message });
        assert.equal(budget.accounting.work, work);
        assert.equal(budget.accounting.retainedBytes, retainedBytes);
        assert.equal(budget.accounting.peakRetainedBytes, retainedBytes);
        assert.equal(budget.accounting.cells, 0);
        assert.deepEqual(events, streamed ? fragments : []);
      } finally { parser.dispose(); budget.dispose(); }
    }
  });
}

test("fragment cancellation stops before charging the next ordinary character", () => {
  const controller = new AbortController();
  const reason = new Error("stop at fragment");
  const budget = new CsvBudget({}, controller.signal);
  const events: string[] = [];
  const parser = new CsvParser({}, budget, {
    text(value) { events.push(value); controller.abort(reason); },
    field() { assert.fail("field after cancellation"); },
    row() { assert.fail("row after cancellation"); }
  });
  try {
    assert.throws(() => parser.push(encoder.encode("a".repeat(4096))), error => error === reason);
    assert.deepEqual(events, ["a".repeat(2048)]);
    assert.equal(budget.accounting.work, 8193);
    assert.equal(budget.accounting.retainedBytes, 12296);
  } finally { parser.dispose(); budget.dispose(); }
});

test("a rejected ordinary character keeps the admitted field prefix", () => {
  for (const input of ["abcdef", '"abcdef']) {
    const budget = new CsvBudget({ fieldBytes: 6 }, new AbortController().signal);
    const parser = new CsvParser({}, budget);
    try {
      assert.throws(() => parser.push(encoder.encode(input)), { code: "LIMIT", message: "Field byte limit exceeded" });
      assert.deepEqual(parser.end(), [{ cells: ["abc"], line: 1 }]);
    } finally { parser.dispose(); budget.dispose(); }
  }
});
