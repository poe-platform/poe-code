import assert from "node:assert/strict";
import { test } from "node:test";
import { CsvBudget, CsvParser, resolveColumns, generatedHeaders } from "./index.js";
const enc = new TextEncoder();
const budget = (): CsvBudget => new CsvBudget({}, new AbortController().signal);

test("public accounting cannot reset quota usage and snapshots survive disposal", () => {
  const b = new CsvBudget({ inputBytes: 1 }, new AbortController().signal);
  b.charge("inputBytes", 1);
  b.charge("retainedBytes", 8);
  const observed = b.accounting;
  assert.equal(Reflect.set(observed, "inputBytes", 0), false);
  assert.throws(() => b.charge("inputBytes", 1), { code: "LIMIT" });
  b.dispose();
  assert.equal(observed.retainedBytes, 8);
  assert.equal(b.accounting.retainedBytes, 0);
  assert.equal(b.accounting.peakRetainedBytes, 8);
});

test("byte admission uses actual storage length without invoking producer accessors", () => {
  for (const accessor of [false, true]) {
    const bytes = Uint8Array.of(97, 10);
    let reads = 0;
    Object.defineProperty(bytes, "byteLength", accessor
      ? { get() { reads++; return 0; } }
      : { value: 0 });
    const b = new CsvBudget({ inputBytes: 1 }, new AbortController().signal);
    const p = new CsvParser({ profile: "utf8-sig-strict-v1" }, b);
    assert.throws(() => p.push(bytes), { code: "LIMIT" });
    assert.equal(reads, 0);
    assert.equal(b.accounting.inputBytes, 0);
    assert.equal(b.accounting.retainedBytes, 0);
  }
});

test("async byte admission matches synchronous rows and quotas without reading producer accessors", async () => {
  for (const shadow of ["none", "value", "accessor"]) {
    const bytes = Uint8Array.of(97, 10);
    let reads = 0;
    if (shadow !== "none")
      Object.defineProperty(bytes, "byteLength", shadow === "accessor"
        ? { get() { reads++; return 0; } }
        : { value: 0 });
    const syncBudget = budget();
    const sync = new CsvParser({}, syncBudget);
    const expected = [...sync.push(bytes), ...sync.end()];
    const asyncBudget = budget();
    const parser = new CsvParser({}, asyncBudget);
    const rows = [];
    for await (const row of parser.pushAsync(bytes)) rows.push(row);
    rows.push(...parser.end());
    assert.deepEqual(rows, expected);
    assert.deepEqual(rows, [{ cells: ["a"], line: 1 }]);
    assert.deepEqual(asyncBudget.accounting, syncBudget.accounting);
    const limitedBudget = new CsvBudget({ inputBytes: 1 }, new AbortController().signal);
    const limited = new CsvParser({}, limitedBudget);
    await assert.rejects(async () => {
      for await (const row of limited.pushAsync(bytes)) assert.fail(JSON.stringify(row));
    }, { code: "LIMIT" });
    assert.equal(limitedBudget.accounting.inputBytes, 0);
    assert.equal(limitedBudget.accounting.retainedBytes, 0);
    assert.equal(reads, 0);
  }
});

test("dialect characters are Unicode scalars, including split supplementary bytes", () => {
  const bytes = enc.encode('a💠b\r\n🟢x\ny🟢💠🟢a🟢🟢b🟢\r\nx🔑💠y💠z\n');
  for (let split = 0; split <= bytes.length; split++) {
    const p = new CsvParser({ profile: "utf8-sig-strict-v1", delimiter: "💠", quote: "🟢", escape: "🔑" }, budget());
    assert.deepEqual([...p.push(bytes.subarray(0, split)), ...p.push(bytes.subarray(split)), ...p.end()], [
      { cells: ["a", "b"], line: 1 },
      { cells: ["x\ny", "a🟢b"], line: 3 },
      { cells: ["x💠y", "z"], line: 4 }
    ]);
  }
  for (const char of ["", "ab", "💠a", "\ud800", "\udc00", "\r", "\n", "\0"])
    for (const key of ["delimiter", "quote", "escape"])
      assert.throws(() => new CsvParser({ [key]: char }, budget()), { code: "ARGUMENT" });
});

test("generated header counts reject invalid arguments before allocation", () => {
  for (const count of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const b = budget();
    assert.throws(() => generatedHeaders(count, b), { code: "ARGUMENT" });
    assert.equal(b.accounting.retainedBytes, 0);
    assert.equal(b.accounting.work, 0);
  }
  assert.deepEqual(generatedHeaders(0, budget()), []);
});

test("empty pure operations still enforce cancellation and invocation lifetime", () => {
  for (const operation of [
    (b: CsvBudget) => generatedHeaders(0, b),
    (b: CsvBudget) => resolveColumns({}, [], b)
  ]) {
    const closed = budget();
    closed.dispose();
    assert.throws(() => operation(closed), { code: "INPUT" });
    const ac = new AbortController();
    const cancelled = new CsvBudget({}, ac.signal);
    ac.abort(false);
    let reason: unknown = "missing";
    try { operation(cancelled); } catch (error) { reason = error; }
    assert.equal(reason, false);
  }
});

test("invalid resource limits and charges return structured argument errors", () => {
  for (const value of [-1, 0.5, NaN, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => new CsvBudget({ inputBytes: value }, new AbortController().signal), { code: "ARGUMENT" });
  }
  for (const value of [-1, 0.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const b = budget();
    assert.throws(() => b.charge("inputBytes", value), { code: "ARGUMENT" });
    assert.equal(b.accounting.inputBytes, 0);
  }
});

test("optimized charges reject invalid amounts without changing accounting", () => {
  for (const method of ["chargeWorkAndRetained", "chargeAppend"] as const) {
    for (const value of [-1000, -1, 0.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      for (const amounts of [[value, 1], [1, value], [value, value]] as const) {
        const b = budget();
        b.chargeWorkAndRetained(2, 4);
        const before = b.accounting;
        assert.throws(() => b[method](amounts[0], amounts[1]), { code: "ARGUMENT" });
        assert.deepEqual(b.accounting, before);
      }
    }
  }
});

test("append charges reject unsafe byte counts before charging work", () => {
  for (const amounts of [[Number.MAX_SAFE_INTEGER, 1], [1, Number.MAX_SAFE_INTEGER]] as const) {
    const b = budget();
    const before = b.accounting;
    assert.throws(() => b.chargeAppend(amounts[0], amounts[1]), { code: "ARGUMENT" });
    assert.deepEqual(b.accounting, before);
  }
});

test("rejected negative charges cannot bypass parser limits", () => {
  for (const method of ["chargeWorkAndRetained", "chargeAppend"] as const) {
    const b = new CsvBudget({ work: 0, retainedBytes: 0 }, new AbortController().signal);
    assert.throws(() => b[method](-1000, -1000), { code: "ARGUMENT" });
    assert.throws(() => new CsvParser({}, b).push(enc.encode("a\n")), { code: "LIMIT" });
    assert.equal(b.accounting.work, 0);
    assert.equal(b.accounting.retainedBytes, 0);
  }
});

test("optimized charges accept zero and exact limits", () => {
  const b = new CsvBudget({ work: 3, retainedBytes: 6, fieldBytes: 4 }, new AbortController().signal);
  b.chargeWorkAndRetained(0, 0);
  b.chargeAppend(0, 0);
  b.chargeWorkAndRetained(1, 2);
  b.chargeAppend(2, 2);
  assert.equal(b.accounting.work, 3);
  assert.equal(b.accounting.retainedBytes, 6);
  assert.equal(b.accounting.peakRetainedBytes, 6);
  assert.throws(() => b.chargeWorkAndRetained(1, 0), { code: "LIMIT" });
  assert.throws(() => b.chargeAppend(3, 1), { code: "LIMIT" });
});

test("strict-v1 preserves records at every byte boundary", () => {
  const bytes = enc.encode('\ufeffa,b,\r\n"é\r\nx","a""b",\r\n\n""\n');
  for (let split = 0; split <= bytes.length; split++) {
    const p = new CsvParser({ profile: "utf8-sig-strict-v1" }, budget());
    assert.deepEqual([...p.push(bytes.subarray(0, split)), ...p.push(bytes.subarray(split)), ...p.end()], [
      { cells: ["a", "b", ""], line: 1 },
      { cells: ["é\r\nx", 'a"b', ""], line: 3 },
      { cells: [], line: 4 },
      { cells: [""], line: 5 }
    ]);
  }
  assert.deepEqual(new CsvParser({ profile: "utf8-sig-strict-v1" }, budget()).end(), []);
});
test("strict-v1 rejects unfinished quotes, closure garbage, escape EOF and NUL", () => {
  for (const input of ['"unfinished', '"a"b\n', '"a"\\b\n', '\\a"b"\n', 'a\\', 'a\0\n']) {
    const p = new CsvParser({ profile: "utf8-sig-strict-v1", escape: "\\" }, budget());
    assert.throws(() => { p.push(enc.encode(input)); p.end(); }, { code: "INPUT" });
  }
});
test("strict dialect controls, empty cells and physical skipping stay independent", () => {
  const p = new CsvParser({ profile: "utf8-sig-strict-v1", tabs: true, delimiter: ";", quote: "'", escape: "\\", skipInitialSpace: true, skipLines: 1 }, budget());
  assert.deepEqual([...p.push(enc.encode("ignored\r\na\tb\r\n 'x\\'y'\t\r\n")), ...p.end()], [
    { cells: ["a", "b"], line: 1 }, { cells: ["x'y", ""], line: 2 }
  ]);
  for (const input of [",", ",\n", ",\r\n"] ) {
    const q = new CsvParser({ profile: "utf8-sig-strict-v1" }, budget());
    assert.deepEqual([...q.push(enc.encode(input)), ...q.end()], [{ cells: ["", ""], line: 1 }]);
  }
  const none = new CsvParser({ profile: "utf8-sig-strict-v1", quoting: 3, escape: "\\" }, budget());
  assert.deepEqual([...none.push(enc.encode('"a",x\\,y\n')), ...none.end()], [{ cells: ['"a"', "x,y"], line: 1 }]);
});
test("explicit unsupported quoting and profile fail before decoding", () => {
  for (const dialect of [{ quoting: 6 }, { profile: "python-3.12" }])
    assert.throws(() => new CsvParser(dialect as never, budget()), { code: "UNSUPPORTED" });
});
test("parser captures dialect ownership and disposed ledgers cannot be reused", () => {
  const dialect = { delimiter: ";", quote: '"' };
  const p = new CsvParser(dialect, budget());
  dialect.delimiter = ",";
  dialect.quote = "'";
  assert.deepEqual(p.push(enc.encode('a;"b;c"\n')), [{ cells: ["a", "b;c"], line: 1 }]);
  const b = budget();
  b.dispose();
  assert.throws(() => b.charge("retainedBytes", 1), { code: "INPUT" });
});
test("strict failures and all resource axes have independent controls", () => {
  for (const limits of [{ fieldBytes: 1 }, { cells: 0 }, { inputBytes: 0 }, { decodedBytes: 0 }, { retainedBytes: 0 }, { work: 0 }]) {
    const p = new CsvParser({ profile: "utf8-sig-strict-v1" }, new CsvBudget(limits, new AbortController().signal));
    assert.throws(() => p.push(enc.encode("a\n")), { code: "LIMIT" });
  }
  for (const bytes of [Uint8Array.of(255), Uint8Array.of(0xc3)]) {
    const p = new CsvParser({ profile: "utf8-sig-strict-v1" }, budget());
    assert.throws(() => { p.push(bytes); p.end(); }, { code: "INPUT" });
  }
  assert.throws(() => resolveColumns({ include: "1-2" }, ["a", "b"], new CsvBudget({ work: 1 }, new AbortController().signal)), { code: "LIMIT" });
});
test("strict parser disposal is terminal and cancellation preserves falsey reason", () => {
  const p = new CsvParser({}, budget());
  p.push(enc.encode('"held'));
  p.dispose();
  p.dispose();
  assert.throws(() => p.push(enc.encode("x")), { code: "INPUT" });
  const ac = new AbortController();
  const q = new CsvParser({}, new CsvBudget({}, ac.signal));
  ac.abort(0);
  let caught: unknown = "missing";
  try { q.end(); } catch (error) { caught = error; }
  assert.equal(caught, 0);
});
test("release selectors independently control colon, open ranges, zero and exclusions", () => {
  const headers = ["id", "id", "3", "x-y", "x:y"];
  assert.deepEqual(resolveColumns({ include: "id,3,id,x-y,x:y" }, headers, budget()), [0, 2, 0, 3, 4]);
  assert.deepEqual(resolveColumns({ include: ":2,2-,3-1" }, ["a", "b", "c"], budget()), [0, 1, 1, 2]);
  assert.deepEqual(resolveColumns({ include: ":1", zero: true }, ["a", "b", "c"], budget()), [1]);
  assert.throws(() => resolveColumns({ include: "1-", zero: true }, ["a", "b", "c"], budget()), { code: "INPUT" });
  assert.deepEqual(resolveColumns({ include: "2,1,2,3", exclude: "2,999,missing,0" }, ["a", "b", "c"], budget()), [0, 2]);
  assert.deepEqual(resolveColumns({ exclude: "2-" }, ["a", "b", "c"], budget()), [0, 2]);
  assert.throws(() => resolveColumns({ exclude: "2-4" }, ["a", "b", "c"], budget()), { code: "INPUT" });
  assert.throws(() => resolveColumns({ exclude: "a-b" }, ["a", "b"], budget()), { code: "INPUT" });
  assert.deepEqual(resolveColumns({ include: " 1 ,+2" }, ["a", "b"], budget()), [0, 1]);
  assert.throws(() => resolveColumns({ include: " a" }, ["a"], budget()), { code: "INPUT" });
  assert.deepEqual(resolveColumns({ include: "" }, ["a", "b"], budget()), [0, 1]);
  assert.deepEqual(resolveColumns({ include: "1," }, ["id", ""], budget()), [0, 1]);
});

test("valid signed zero remains positional before hyphen range fallback", () => {
  assert.deepEqual(resolveColumns({ include: "-0, -00 ", zero: true }, ["a", "b"], budget()), [0, 0]);
  assert.deepEqual(resolveColumns({ exclude: "-0", zero: true }, ["a", "b"], budget()), [1]);
  assert.deepEqual(resolveColumns({ include: "-2" }, ["a", "b", "c"], budget()), [0, 1]);
});

test("explicit encodings preserve Python BOM and Latin-1 behavior across byte splits", () => {
  for (const [encoding, bytes, cell] of [
    ["utf-8", enc.encode('\ufeffname\n'), '\ufeffname'],
    ["utf-8-sig", enc.encode('\ufeffname\n'), 'name'],
    ["latin1", Uint8Array.of(0x80, 0xe9, 10), '\u0080é']
  ] as const) for (let split = 0; split <= bytes.length; split++) {
    const p = new CsvParser({ encoding }, budget());
    assert.deepEqual([...p.push(bytes.subarray(0, split)), ...p.push(bytes.subarray(split)), ...p.end()], [{ cells: [cell], line: 1 }]);
  }
  assert.throws(() => new CsvParser({ encoding: 'ascii' }, budget()).push(Uint8Array.of(0xff)), { code: 'INPUT' });
});

test("unregistered codec spellings fail CSV qualification", () => {
  for (const encoding of ["utf8-sig", "UTF8_SIG", "unknown"]) {
    assert.throws(() => new CsvParser({ encoding }, budget()), {
      code: "UNSUPPORTED", message: "Unsupported CSV encoding"
    });
  }
});

test("QUOTE_NONNUMERIC converts unquoted numbers and field sizes count Unicode scalars", () => {
  const p = new CsvParser({ quoting: 2, fieldCharacters: 4 }, budget());
  assert.deepEqual(p.push(enc.encode('"name","n"\n"😀😀",2\n"x",-0\n')), [
    { cells: ['name', 'n'], line: 1 }, { cells: ['😀😀', 2], line: 2 }, { cells: ['x', -0], line: 3 }
  ]);
  assert.throws(() => p.push(enc.encode('abc,1\n')), { code: 'INPUT' });
  assert.throws(() => new CsvParser({ fieldCharacters: 2 }, budget()).push(enc.encode('😀😀😀\n')), { code: 'INPUT' });
});

test("cooperative checkpoint observes cancellation after a frozen-clock yield", async () => {
  const controller = new AbortController(), b = new CsvBudget({}, controller.signal);
  b.charge('work', 4096);
  const reason = new Error('canceled during yield');
  const timer = setImmediate(() => controller.abort(reason));
  try { await assert.rejects(b.checkpoint(), error => error === reason); }
  finally { clearImmediate(timer); b.dispose(); }
});

test("numeric quoting uses Python decimal syntax and retains floats", () => {
  const p = new CsvParser({ quoting: 2 }, budget());
  assert.deepEqual(p.push(enc.encode('inf,-inf,nan,1e-7,1e16\n'))[0]!.cells, [Infinity, -Infinity, NaN, 1e-7, 1e16]);
  for (const value of ['0x10', ' ', '1__2']) {
    assert.throws(() => new CsvParser({ quoting: 2 }, budget()).push(enc.encode(value + '\n')), { code: 'INPUT' });
  }
});

test("work-count yields invoke the shell's registered checkpoint", async () => {
  const { registerYieldCheckpoint } = await import('safe-bash-contracts/yield');
  const controller = new AbortController(), b = new CsvBudget({}, controller.signal);
  let calls = 0;
  registerYieldCheckpoint(controller.signal, () => calls++);
  b.charge('work', 4096);
  await b.checkpoint();
  assert.equal(calls, 1);
  b.dispose();
});

for (const quoting of [4, 5] as const) test(`quoting mode ${quoting} preserves quoted text and handles unquoted cells across byte splits`, () => {
  const bytes = enc.encode('"name","value","empty"\n"é,😀",2,\n"text","2",""\n');
  for (let split = 0; split <= bytes.length; split++) {
    const b = budget();
    const p = new CsvParser({ quoting }, b);
    try {
      assert.deepEqual([...p.push(bytes.subarray(0, split)), ...p.push(bytes.subarray(split)), ...p.end()], [
        { cells: ['name', 'value', 'empty'], line: 1 },
        { cells: ['é,😀', quoting === 4 ? 2 : '2', ''], line: 2 },
        { cells: ['text', '2', ''], line: 3 }
      ]);
    } finally { p.dispose(); b.dispose(); }
  }
  const b = budget();
  const p = new CsvParser({ quoting }, b);
  try {
    if (quoting === 4) assert.throws(() => p.push(enc.encode('unquoted\n')), { code: 'INPUT' });
    else assert.deepEqual(p.push(enc.encode('unquoted\n')), [{ cells: ['unquoted'], line: 1 }]);
  } finally { p.dispose(); b.dispose(); }
});
