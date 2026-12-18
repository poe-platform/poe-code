import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { csvclean } from "./commands/csvclean.js";
import * as csv from "./csv.js";
import { defaultLimits, type InvocationContext } from "./engine.js";
import { CsvkitOutputBudgetError, CsvkitWorkBudgetError } from "./errors.js";
import { Runtime, type Settings } from "./runtime.js";

function fixture(value: string, overrides: Partial<InvocationContext> = {}, options: Settings = {}) {
  const stdout: string[] = [], stderr: string[] = [];
  const context: InvocationContext = {
    cwd: "/work", fs: { readFile: async () => { throw new Error("unexpected read"); }, writeFile: async () => { throw new Error("unexpected write"); } },
    stdin: (async function* () {})(), stdinIsDefault: true,
    stdout: { write: async bytes => { stdout.push(new TextDecoder().decode(bytes)); } },
    stderr: { write: async bytes => { stderr.push(new TextDecoder().decode(bytes)); } },
    terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 },
    env: {}, codecs: [], compression: [], databases: [],
    locale: { profile: "C", timezone: "UTC", formatNumber: String }, clock: { now: () => 0 },
    limits: defaultLimits, signal: new AbortController().signal, registerCleanup: () => {}, ...overrides
  };
  const runtime = new Runtime(context, csvclean, { length_mismatch: true, omit_error_rows: true, ...options });
  vi.spyOn(runtime, "records").mockImplementation(async function* () {
    yield { cells: ["a", "b"], line: 1 };
    yield { cells: [value], line: 2 };
  });
  return { runtime, stdout, stderr };
}

for (const quotes of [16, 64, 256]) test(`csvclean refuses ${quotes} quotes before constructing the error row`, async () => {
  const f = fixture('"'.repeat(quotes), { limits: { ...defaultLimits, maxOutputBytes: 24 } });
  const serialize = vi.spyOn(csv, "writeCsvRow");
  try {
    await assert.rejects(csvclean.execute(f.runtime), CsvkitOutputBudgetError);
    assert.deepEqual(f.stdout, ["a,b\n"]);
    assert.deepEqual(f.stderr, ["line_number,msg,a,b\n"]);
    assert.equal(serialize.mock.results.at(-1)?.type, "throw");
  } finally { serialize.mockRestore(); await f.runtime.close(); }
});

for (const [options, stdout, header, row] of [
  [{}, "a,b\n", "line_number,msg,a,b\n", '1,"Expected 2 columns, found 1 columns","é""💠"\n'],
  [{ label: 'batch,"' }, "a,b\n", "label,line_number,msg,a,b\n", '"batch,""",1,"Expected 2 columns, found 1 columns","é""💠"\n'],
  [{ label: "-", line_numbers: true }, "line_number,a,b\n", "line_number,label,line_number,msg,a,b\n", '1,stdin,1,"Expected 2 columns, found 1 columns","é""💠"\n']
] as const) test(`csvclean admits an exact UTF-8 report with ${JSON.stringify(options)}`, async () => {
  const bytes = new TextEncoder().encode(stdout + header + row).byteLength;
  for (const maxOutputBytes of [bytes - 1, bytes]) {
    const f = fixture('é"💠', { limits: { ...defaultLimits, maxOutputBytes } }, options);
    const serialize = vi.spyOn(csv, "writeCsvRow");
    try {
      if (maxOutputBytes === bytes) {
        assert.equal(await csvclean.execute(f.runtime), 1);
        assert.deepEqual(f.stderr, [header, row]);
      } else {
        await assert.rejects(csvclean.execute(f.runtime), CsvkitOutputBudgetError);
        assert.deepEqual(f.stderr, [header]);
        assert.equal(serialize.mock.results.at(-1)?.type, "throw");
      }
      assert.deepEqual(f.stdout, [stdout]);
    } finally { serialize.mockRestore(); await f.runtime.close(); }
  }
});

test("csvclean reserves the escaped diagnostic's retained representation before construction", async () => {
  const value = '"'.repeat(16);
  const row = '1,"Expected 2 columns, found 1 columns","' + '"'.repeat(32) + '"\n';
  // Output header, retained input error, diagnostic header, escaped diagnostic.
  const exact = 8 + 80 + value.length * 2 + 40 + row.length * 2;
  for (const maxRetainedBytes of [exact - 1, exact]) {
    const f = fixture(value, { limits: { ...defaultLimits, maxRetainedBytes } });
    const serialize = vi.spyOn(csv, "writeCsvRow");
    try {
      if (maxRetainedBytes === exact) {
        assert.equal(await csvclean.execute(f.runtime), 1);
        assert.deepEqual(f.stderr, ["line_number,msg,a,b\n", row]);
      } else {
        await assert.rejects(csvclean.execute(f.runtime), /retained byte budget exceeded/);
        assert.deepEqual(f.stderr, ["line_number,msg,a,b\n"]);
        assert.equal(serialize.mock.results.at(-1)?.type, "throw");
      }
    } finally { serialize.mockRestore(); await f.runtime.close(); }
  }
});

test("csvclean charges diagnostic formatting to the work budget before construction", async () => {
  const f = fixture('"'.repeat(64), { limits: { ...defaultLimits, maxWork: 150 } });
  const serialize = vi.spyOn(csv, "writeCsvRow");
  try {
    await assert.rejects(csvclean.execute(f.runtime), CsvkitWorkBudgetError);
    assert.deepEqual(f.stdout, ["a,b\n"]);
    assert.deepEqual(f.stderr, ["line_number,msg,a,b\n"]);
    assert.equal(serialize.mock.results.at(-1)?.type, "throw");
  } finally { serialize.mockRestore(); await f.runtime.close(); }
});

for (const failure of ["sink", "abort"] as const) test(`csvclean awaits diagnostic backpressure and stops on ${failure}`, async () => {
  const controller = new AbortController();
  const reason = new Error(failure);
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  let writes = 0;
  const f = fixture('"'.repeat(16), { signal: controller.signal, stderr: { async write() {
    writes++;
    entered();
    await pending;
    if (failure === "sink") throw reason;
  } } });
  const serialize = vi.spyOn(csv, "writeCsvRow");
  const operation = csvclean.execute(f.runtime);
  const rejected = assert.rejects(operation, error => error === reason);
  try {
    await started;
    assert.equal(serialize.mock.calls.length, 2);
    if (failure === "abort") controller.abort(reason);
    release();
    await rejected;
    assert.equal(writes, 1);
    assert.equal(serialize.mock.calls.length, 2);
    assert.deepEqual(f.stdout, ["a,b\n"]);
  } finally { release(); await rejected; serialize.mockRestore(); await f.runtime.close(); }
});

test("csvclean admits diagnostic headers before construction too", async () => {
  const f = fixture("x", { limits: { ...defaultLimits, maxOutputBytes: 4 } });
  const serialize = vi.spyOn(csv, "writeCsvRow");
  try {
    await assert.rejects(csvclean.execute(f.runtime), CsvkitOutputBudgetError);
    assert.deepEqual(f.stdout, ["a,b\n"]);
    assert.deepEqual(f.stderr, []);
    assert.equal(serialize.mock.results.at(-1)?.type, "throw");
  } finally { serialize.mockRestore(); await f.runtime.close(); }
});

test("csvclean checks cancellation while measuring an error row", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel formatting");
  let diagnosticSteps = 0, headerWritten = false;
  const f = fixture('"'.repeat(64), {
    signal: controller.signal,
    stderr: { async write() { headerWritten = true; } }
  });
  const originalStep = f.runtime.step;
  vi.spyOn(f.runtime, "step").mockImplementation(units => {
    if (headerWritten && ++diagnosticSteps === 10) controller.abort(reason);
    originalStep(units);
  });
  const serialize = vi.spyOn(csv, "writeCsvRow");
  try {
    await assert.rejects(csvclean.execute(f.runtime), error => error === reason);
    assert.equal(diagnosticSteps, 10);
    assert.equal(serialize.mock.results.at(-1)?.type, "throw");
    assert.deepEqual(f.stdout, ["a,b\n"]);
  } finally { serialize.mockRestore(); await f.runtime.close(); }
});

test("csvclean diagnostic metadata does not consume data-column allowance", async () => {
  const f = fixture("x", { limits: { ...defaultLimits, maxColumns: 2 } });
  try {
    assert.equal(await csvclean.execute(f.runtime), 1);
    assert.deepEqual(f.stderr, ["line_number,msg,a,b\n", '1,"Expected 2 columns, found 1 columns",x\n']);
  } finally { await f.runtime.close(); }
});
