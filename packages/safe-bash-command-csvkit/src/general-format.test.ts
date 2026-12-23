import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, test, vi } from "vitest";
import { OwnedArguments } from "./argv.js";
import { utf8Codec } from "./codecs/utf8.js";
import type { CsvkitContext } from "./contracts.js";
import { defaultLimits, execute } from "./engine.js";
import { portableLocale } from "./portable-locale.js";
import { createReplayFile } from "./table/storage.js";

async function invoke(input: string, argv: readonly string[], overrides: Partial<CsvkitContext> = {}) {
  let stdout = "", stderr = "";
  const backing = createMemoryFuseFileSystem();
  const cleanups: (() => Promise<void>)[] = [];
  const context: CsvkitContext = {
    argv: new OwnedArguments(argv.map(value => new TextEncoder().encode(value)), defaultLimits), cwd: "/",
    fs: { createReplayFile: ({ signal, retain }) => createReplayFile(backing, "/", signal, retain), readFile: async () => { throw new Error("unexpected read"); }, writeFile: async () => { throw new Error("unexpected write"); } },
    stdin: (async function* () { yield new TextEncoder().encode(input); })(), stdinIsDefault: false,
    stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
    terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 },
    env: {}, codecs: [utf8Codec], compression: [], databases: [], locale: portableLocale,
    clock: { now: () => 0 }, limits: defaultLimits, signal: new AbortController().signal,
    registerCleanup: cleanup => { cleanups.push(cleanup); }, ...overrides
  };
  try { return { status: await execute("csvstat", context), stdout, stderr }; }
  finally { await Promise.all(cleanups.map(cleanup => cleanup())); }
}

// Recorded csvkit 2.2.0, CPython 3.14.0, LC_ALL=C.
// csvstat utility SHA-256: 049d7423f21e8b1097418d4855111e8d99871c7d387a2129c99ae79c95e1ccc5.
test.each([
  ["9007199254740993", "%g", "9.0072e+15\n"],
  ["-9007199254740993.9", "%g", "-9.0072e+15\n"],
  ["12.9999999999999999", "%g", "13\n"],
  ["0.5", "%g", "0.5\n"],
  ["10", "%g", "1\n"],
  ["123.000", "%g", "123\n"],
  ["2.5e10", "%g", "2.5e+1\n"],
  ["2.5e-10", "%g", "2.5e-1\n"],
  ["0.0625", "%g", "0.0625\n"],
  ["1e23", "%g", "1e+23\n"],
  ["9007199254740993", "%.3g", "9.01e+15\n"],
  ["-9007199254740993.9", "%.3g", "-9.01e+15\n"],
  ["12.9999999999999999", "%.3g", "13\n"],
  ["0.5", "%.3g", "0.5\n"],
  ["10", "%.3g", "1\n"],
  ["123.000", "%.3g", "123\n"],
  ["2.5e10", "%.3g", "2.5e+1\n"],
  ["2.5e-10", "%.3g", "2.5e-1\n"],
  ["0.0625", "%.3g", "0.0625\n"],
  ["1e23", "%.3g", "1e+23\n"],

])("csvstat general formatting: %s with %s", async (value, format, stdout) => {
  expect(await invoke(`x\n${value}\n`, ["-y0", "--max", "--decimal-format", format])).toEqual({ status: 0, stdout, stderr: "" });
});

test.each([
  ["0.0625", "%.3g", "0.0625"],
  ["10", "%g", "10"],
  ["2.5e10", "%g", "2.5e+10"],
  ["0", "%g", "0"],
  ["-0", "%g", "-0"],
  ["2.5", "%.0g", "2"],
  ["3.5", "%.1g", "4"],
  ["999.5", "%.3g", "1e+03"],
  ["999.4", "%.3g", "999"],
  ["0.00009999", "%.3g", "0.0001"],
  ["0.00009994", "%.3g", "9.99e-05"],
  ["1e23", "%.20g", "9.9999999999999991611e+22"],
  ["5e-324", "%.3g", "4.94e-324"],
  ["1.7976931348623157e308", "%.3g", "1.8e+308"],
  ["1.5", "%.101g", "1.5"],
  ["NaN", "%g", "nan"],
  ["-Infinity", "%g", "-inf"],
])("portable general formatting: %s with %s", (value, format, expected) => {
  expect(portableLocale.formatNumber(value, "C", format, true)).toBe(expected);
});

test.each([
  [{ maxDecimalDigits: 16 }, "Decimal formatting budget exceeded"],
  [{ maxDecimalExponent: 16 }, "Decimal formatting budget exceeded"],
  [{ maxWork: 2048 }, "work budget exceeded"],
  [{ maxRetainedBytes: 4096 }, "retained byte budget exceeded"],
])("general formatting admits expansion before allocation under %j", (limits, diagnostic) => {
  let work = 0, retained = 0;
  const budget = {
    limits: { ...defaultLimits, ...limits },
    step(units = 1) { work += units; if (work > budget.limits.maxWork) throw new Error("work budget exceeded"); },
    retain(bytes: number) { retained += bytes; if (retained > budget.limits.maxRetainedBytes) throw new Error("retained byte budget exceeded"); }
  };
  const bigint = vi.spyOn(globalThis, "BigInt");
  const pad = vi.spyOn(String.prototype, "padStart");
  try {
    expect(() => portableLocale.formatNumber("2.5", "C", "%.5000g", false, budget)).toThrow(diagnostic);
    expect(bigint).not.toHaveBeenCalled();
    expect(pad).not.toHaveBeenCalled();
  } finally { bigint.mockRestore(); pad.mockRestore(); }
});

test.each([{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }])("csvstat general formatting enforces invocation limits %j", async limits => {
  const result = await invoke("x\n9007199254740993\n", ["-y0", "--max", "--decimal-format", "%g"], { limits: { ...defaultLimits, ...limits } });
  expect(result.status).toBe(78);
  expect(result.stdout).toBe("");
});

test("general formatting admits stripped output at high precision", async () => {
  expect(await invoke("x\n2.5\n", ["-y0", "--max", "--decimal-format", "%.5000g"], {
    limits: { ...defaultLimits, maxOutputBytes: 4 }
  })).toEqual({ status: 0, stdout: "2.5\n", stderr: "" });
});

test.each(["2.5", "-2.5"])("general formatting checks output admission before expanding %s", value => {
  const bigint = vi.spyOn(globalThis, "BigInt");
  try {
    expect(() => portableLocale.formatNumber(value, "C", "%.5000g", false, {
      limits: { ...defaultLimits, maxOutputBytes: 0 }, step() {}, retain() {}
    })).toThrow("output byte budget exceeded");
    expect(bigint).not.toHaveBeenCalled();
  } finally { bigint.mockRestore(); }
});

test("general formatting observes cancellation before expansion", () => {
  const reason = new Error("cancel formatting");
  expect(() => portableLocale.formatNumber("2.5", "C", "%.5000g", false, {
    limits: defaultLimits, retain() {}, step(units = 1) { if (units > 1) throw reason; }
  })).toThrow(reason);
});
