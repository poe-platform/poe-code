import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource } from "safe-bash-contracts";
import { Budget, LimitError } from "./budget.js";
import { Scanner } from "./csv.js";
import { defaultLimits } from "./options.js";

const encoder = new TextEncoder();

test("plain cells share retained storage and remain owned by their row", async () => {
  const budget = new Budget({ ...defaultLimits, maxRetainedBytes: 201 }, new AbortController().signal);
  const scanner = new Scanner(toByteSource("abc,,def\nz\n"), 44, "select", budget);
  try {
    const first = (await scanner.next())!;
    assert.equal(budget.retained, 136);
    for (const cell of first.cells) assert.equal(cell.raw, cell.decoded);
    const second = (await scanner.next())!;
    assert.deepEqual(first.cells[0]!.decoded.view(), encoder.encode("abc"));
    second.free();
    assert.equal(budget.retained, 136);
    first.free();
    first.free();
    assert.equal(budget.retained, 0);
    assert.equal(await scanner.next(), undefined);
  } finally { await scanner.close(); }
});

test("chunked CSV preserves raw bytes and only separates quoted decoding", async () => {
  const input = Uint8Array.from([
    239, 187, 191, ...encoder.encode('plain,,"a,b","a""b","a\r\nb","",'), 255, 254, 13, 10,
  ]);
  const expected = [
    [encoder.encode("plain"), encoder.encode("plain")],
    [encoder.encode(""), encoder.encode("")],
    [encoder.encode('"a,b"'), encoder.encode("a,b")],
    [encoder.encode('"a""b"'), encoder.encode('a"b')],
    [encoder.encode('"a\r\nb"'), encoder.encode("a\r\nb")],
    [encoder.encode('""'), encoder.encode("")],
    [Uint8Array.of(255, 254), Uint8Array.of(255, 254)],
  ];
  for (const chunkSize of [1, 2, 7, input.length]) {
    const budget = new Budget(defaultLimits, new AbortController().signal);
    const scanner = new Scanner((async function* () {
      for (let offset = 0; offset < input.length; offset += chunkSize) yield input.subarray(offset, offset + chunkSize);
    })(), 44, "select", budget);
    try {
      const row = (await scanner.next())!;
      assert.equal(row.width, expected.length);
      for (const [index, cell] of row.cells.entries()) {
        const [raw, decoded] = expected[index]!;
        assert.deepEqual(cell.raw.view(), raw);
        assert.deepEqual(cell.decoded.view(), decoded);
        assert.equal(cell.faithful, true);
        assert.equal(cell.raw === cell.decoded, index < 2 || index === 6);
      }
      row.free();
      assert.equal(await scanner.next(), undefined);
      assert.equal(budget.retained, 0);
    } finally { await scanner.close(); }
  }
});

test("headers retain permissive quotes and custom quote decoding", async () => {
  for (const [text, quote, decoded, faithful] of [
    ['a"b,"c"d\n', 34, ['a"b', 'cd'], true],
    ["plain,'a,b'\n", 39, ['plain', 'a,b'], false],
    ['plain,"unterminated', 34, ['plain', 'unterminated'], false],
  ] as const) {
    const budget = new Budget(defaultLimits, new AbortController().signal);
    const scanner = new Scanner(toByteSource(text), 44, "headers", budget, budget.signal, quote);
    try {
      const row = (await scanner.next())!;
      assert.deepEqual(row.cells.map(cell => new TextDecoder().decode(cell.decoded.view())), decoded);
      assert.equal(row.cells[0]!.raw, row.cells[0]!.decoded);
      assert.notEqual(row.cells[1]!.raw, row.cells[1]!.decoded);
      assert.equal(row.cells[1]!.faithful, faithful);
      row.free();
      assert.equal(budget.retained, 0);
    } finally { await scanner.close(); }
  }
});

test("finite scanner limits release completed and partial cells", async () => {
  for (const limits of [
    { maxRetainedBytes: 100 }, { maxCellBytes: 3 }, { maxRecordBytes: 7 },
    { maxColumns: 2 }, { maxInputBytes: 5 }, { maxWork: 1 },
  ]) {
    const budget = new Budget({ ...defaultLimits, ...limits }, new AbortController().signal);
    const scanner = new Scanner(toByteSource('ok,plain,"quoted"\n'), 44, "select", budget);
    try {
      await assert.rejects(scanner.next(), LimitError);
      assert.equal(budget.retained, 0);
    } finally { await scanner.close(); }
  }
});

test("plain and quoted growth yield to cancellation and release retained bytes", async () => {
  for (const quote of ["", '"']) {
    const controller = new AbortController();
    const budget = new Budget(defaultLimits, controller.signal);
    const scanner = new Scanner(toByteSource(quote + "a".repeat(100_000) + quote), 44, "select", budget);
    const reason = new Error("cancel scanner");
    const timer = setTimeout(() => controller.abort(reason), 0);
    try {
      await assert.rejects(scanner.next(), error => error === reason);
      assert.equal(budget.retained, 0);
    } finally { clearTimeout(timer); await scanner.close(); }
  }
});

test("cell mutation and independent disposal preserve capacity charges and borrowed views", async () => {
  const budget = new Budget(defaultLimits, new AbortController().signal);
  const scanner = new Scanner(toByteSource('abc,"def",tail\nnext,row,kept\n'), 44, "sort", budget);
  try {
    const row = (await scanner.next())!;
    const [plain, quoted, tail] = row.cells;
    assert.equal(budget.retained, 148);
    const view = plain!.raw.view();
    view[0] = 122;
    assert.deepEqual(plain!.decoded.view(), encoder.encode("zbc"));
    plain!.decoded.pop();
    await plain!.decoded.push(100);
    assert.deepEqual(view, encoder.encode("zbd"));
    await plain!.decoded.push(101);
    await plain!.decoded.push(102);
    assert.deepEqual(plain!.raw.view(), encoder.encode("zbdef"));
    assert.deepEqual(view, encoder.encode("zbd"));
    assert.equal(budget.retained, 152);
    quoted!.decoded.view()[0] = 120;
    assert.deepEqual(quoted!.raw.view(), encoder.encode('"def"'));
    tail!.raw.free();
    tail!.decoded.free();
    assert.equal(budget.retained, 148);
    const next = (await scanner.next())!;
    next.free();
    assert.equal(budget.retained, 148);
    row.free();
    row.free();
    assert.equal(budget.retained, 0);
    assert.deepEqual(view, encoder.encode("zbd"));
    await plain!.raw.push(42);
    assert.deepEqual(plain!.decoded.view(), Uint8Array.of(42));
    assert.equal(budget.retained, 1);
    plain!.raw.free();
    assert.equal(budget.retained, 0);
  } finally { await scanner.close(); }
});
