import { expect, test, vi } from "vitest";
import { OwnedArguments } from "./argv.js";
import { utf8Codec } from "./codecs/utf8.js";
import type { CsvkitContext, CsvkitLimits } from "./contracts.js";
import { defaultLimits, execute, run } from "./engine.js";
import { portableLocale } from "./portable-locale.js";

async function invoke(precision: number, limits: Partial<CsvkitLimits>, sdk = false) {
  let stdout = "", stderr = "";
  const formatted: number[] = [];
  const powers: number[] = [];
  const originalBigInt = BigInt;
  const bigint = vi.spyOn(globalThis, "BigInt").mockImplementation(value => {
    if (value === precision) powers.push(precision);
    return originalBigInt(value);
  });
  const cleanups: (() => Promise<void>)[] = [];
  const context: CsvkitContext = {
    argv: new OwnedArguments(["-y0", "--max", "--decimal-format", `%.${precision}f`].map(value => new TextEncoder().encode(value)), defaultLimits),
    cwd: "/", fs: {
      readFile: async () => { throw new Error("unexpected read"); },
      writeFile: async () => { throw new Error("unexpected write"); }
    },
    stdin: (async function* () { yield new TextEncoder().encode("n\n2\n"); })(), stdinIsDefault: false,
    stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
    terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 },
    env: {}, codecs: [utf8Codec], compression: [], databases: [],
    locale: { ...portableLocale, formatNumber(...args) {
      const result = portableLocale.formatNumber(...args);
      formatted.push(result.length);
      return result;
    } },
    clock: { now: () => 0 }, limits: { ...defaultLimits, ...limits }, signal: new AbortController().signal,
    registerCleanup: cleanup => { cleanups.push(cleanup); }
  };
  try {
    const status = sdk ? await run({ command: "csvstat", settings: { sniff_limit: 0, max_only: true, decimal_format: `%.${precision}f` } }, context) : await execute("csvstat", context);
    return { status, stdout, stderr, formatted, powers };
  } finally {
    bigint.mockRestore();
    await Promise.all(cleanups.map(cleanup => cleanup()));
  }
}

// Include the admitted 8 KiB decode window before exercising decimal budgets.
const reportedLimits = { maxOutputBytes: 64, maxRetainedBytes: 8192 + 4096, maxDecimalDigits: 8, maxDecimalExponent: 8, maxWork: 2048 };

test.each([false, true])("csvstat admits decimal expansion before allocation (SDK %s)", async sdk => {
  for (const precision of [1024, 4096]) for (const limits of [reportedLimits, { maxRetainedBytes: 8192 + 4096 }, { maxWork: 2048 }]) {
    const result = await invoke(precision, limits, sdk);
    expect(result.status).toBe(78);
    expect(result.stdout).toBe("");
    expect(result.formatted).toEqual([]);
    expect(result.powers).toEqual([]);
    const small = await invoke(3, limits, sdk);
    expect(small, JSON.stringify(limits)).toMatchObject({ status: 0, stdout: "2\n", stderr: "", formatted: [5] });
    expect(small.powers).toContain(3);
  }
});

test.each([{}, { maxOutputBytes: 64 }])("csvstat preserves admitted precision with limits %j", async limits => {
  const result = await invoke(4096, limits);
  expect(result).toMatchObject({ status: 0, stdout: "2\n", stderr: "", formatted: [4098] });
  expect(result.powers).toContain(4096);
});

test.each([{ maxDecimalDigits: 1 }, { maxDecimalExponent: 1 }])("csvstat preserves decimal caps %j", async limits => {
  expect(await invoke(4096, limits)).toMatchObject({ status: 78, stdout: "", formatted: [], powers: [] });
});

test("formatting refuses excessive work without a precision-sized admission loop", () => {
  let work = 0;
  const failure = new Error("work budget exceeded");
  const step = vi.fn((units = 1) => { work += units; if (work > 2048) throw failure; });
  expect(() => portableLocale.formatNumber("2", "C", "%.4096f", false, {
    limits: { ...defaultLimits, maxWork: 2048 }, step, retain: () => {}
  })).toThrow(failure);
  expect(step.mock.calls.length).toBeLessThan(10);
});
