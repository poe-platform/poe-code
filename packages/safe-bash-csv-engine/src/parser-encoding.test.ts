import assert from "node:assert/strict";
import test from "node:test";
import { CsvBudget, CsvParser } from "./index.js";

// Compact csvkit 2.2.0 captures from docs/csvkit/encoding-reference.json,
// plus the shared decoder's existing UTF-32 and Windows code-page contract.
const cases = [
  ["utf-8-sig", "efbbbf6e616d650ac3a90a", "é"],
  ["utf-16", "fffe6e0061006d0065000a00e9000a00", "é"],
  ["UTF-16LE", "6e0061006d0065000a00e9000a00", "é"],
  ["utf_16_be", "006e0061006d0065000a00e9000a", "é"],
  ["windows-1252", "6e616d650ae9800a", "é€"],
  ["cp1251", "6e616d650ac00a", "А"],
  ["latin-1", "6e616d650a800a", "\u0080"],
  ["u8", "6e616d650ac3a90a", "é"],
  ["utf-32", "fffe00006e000000610000006d000000650000000a000000e90000000a000000", "é"],
] as const;

for (const [encoding, hex, value] of cases) test(`CSV parser decodes ${encoding} across byte boundaries`, () => {
  const bytes = Buffer.from(hex, "hex");
  for (const size of [1, bytes.length]) {
    const budget = new CsvBudget({}, new AbortController().signal);
    const parser = new CsvParser({ encoding }, budget);
    try {
      const rows = [];
      for (let offset = 0; offset < bytes.length; offset += size) rows.push(...parser.push(bytes.subarray(offset, offset + size)));
      rows.push(...parser.end());
      assert.deepEqual(rows.map(row => row.cells), [["name"], [value]]);
      assert.equal(budget.accounting.inputBytes, bytes.length);
    } finally { parser.dispose(); budget.dispose(); }
  }
});

test("CSV codecs preserve strict failures and bounded decoding", () => {
  for (const [encoding, hex] of [["cp1252", "81"], ["utf-16", "61000a00"], ["utf-16-le", "00d8"], ["utf-16-be", "00"]] as const) {
    const budget = new CsvBudget({}, new AbortController().signal);
    const parser = new CsvParser({ encoding }, budget);
    try {
      assert.throws(() => { parser.push(Buffer.from(hex, "hex")); parser.end(); }, { code: "INPUT" });
    } finally { parser.dispose(); budget.dispose(); }
  }
  for (const limits of [{ inputBytes: 1 }, { decodedBytes: 1 }, { retainedBytes: 1 }, { work: 1 }]) {
    const budget = new CsvBudget(limits, new AbortController().signal);
    const parser = new CsvParser({ encoding: "utf-16" }, budget);
    try { assert.throws(() => parser.push(Buffer.from(cases[1][1], "hex")), { code: "LIMIT" }); }
    finally { parser.dispose(); budget.dispose(); }
  }
  const budget = new CsvBudget({}, new AbortController().signal);
  try {
    for (const encoding of ["unknown", "utf8-sig", "utf-8:ignore", ""]) {
      assert.throws(() => new CsvParser({ encoding }, budget), { code: "UNSUPPORTED" });
    }
  } finally { budget.dispose(); }
});
