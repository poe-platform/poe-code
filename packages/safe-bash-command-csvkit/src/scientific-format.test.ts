import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { describe, expect, test } from "vitest";
import { OwnedArguments } from "./argv.js";
import { utf8Codec } from "./codecs/utf8.js";
import type { CsvkitContext } from "./contracts.js";
import { defaultLimits, execute } from "./engine.js";
import { portableLocale } from "./portable-locale.js";
import { createReplayFile } from "./table/storage.js";
import reference from "../../../docs/csvkit/csvstat-reference.json" with { type: "json" };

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

test.each([
  ["2.50", "%.2e", "2.50e+00"],
  ["2500", "%.2e", "2.50e+03"],
  ["0.025", "%.2e", "2.50e-02"],
  ["-2500", "%.2e", "-2.50e+03"],
  ["-0", "%.2e", "-0.00e+00"],
  ["0", "%e", "0.000000e+00"],
  ["1.25", "%.1e", "1.2e+00"],
  ["1.75", "%.1e", "1.8e+00"],
  ["9.999", "%.2e", "1.00e+01"],
  ["2.675", "%.2e", "2.67e+00"],
  ["5e-324", "%.2e", "4.94e-324"],
  ["1.7976931348623157e308", "%.2e", "1.80e+308"],
  ["2.5", "%.0e", "2e+00"],
  ["10", "%i", "10"],
  ["0.5", "%.0f", "0"],
  ["2.5e10", "%.0e", "2e+10"],
  ["2.5e10", "%.3e", "2.500e+10"],
  ["1e-7", "%.20e", "9.99999999999999954748e-08"],
  ["1e23", "%.20e", "9.99999999999999916114e+22"],
  ["1.5", "%.101e", "1.5" + "0".repeat(100) + "e+00"],
  ["-0", "%.2E", "-0.00E+00"],
  ["0", "%E", "0.000000E+00"],
  ["1.25", "%.1E", "1.2E+00"],
  ["1.75", "%.1E", "1.8E+00"],
  ["9.999", "%.2E", "1.00E+01"],
  ["5e-324", "%.2E", "4.94E-324"],
  ["1.7976931348623157e308", "%.2E", "1.80E+308"],
  ["2.5", "%.0E", "2E+00"],
  ["2.5", "%.3f", "2.500"],
  ["0.0625", "%.3f", "0.062"],
])("portable scientific formatting: %s with %s", (value, format, expected) => {
  expect(portableLocale.formatNumber(value, "C", format, true)).toBe(expected);
});

// Recorded csvkit 2.2.0 / CPython 3.14.0 results, LC_ALL=C.
test.each([
  ["10", "%i", "1\n"],
  ["10", "%d", "1\n"],
  ["10", "%s", "1\n"],
  ["0.5", "%i", "\n"],
  ["0.5", "%.0f", "\n"],
  ["10", "%.0f", "1\n"],
  ["2.5e10", "%i", "25\n"],
  ["2.5e10", "%.0f", "25\n"],
  ["2.5e10", "%.0e", "2e+1\n"],
  ["2.5e-10", "%.0e", "3e-1\n"],
  ["123.000", "%.0e", "1e+02\n"],
  ["2.5e10", "%.3e", "2.500e+1\n"],
  ["2.5e-10", "%.3e", "2.500e-1\n"],
  ["10", "%.2f", "10\n"],
  ["2.5", "%.2e", "2.50e+\n"],
  ["2500", "%.2e", "2.50e+03\n"],
  ["0.025", "%.2e", "2.50e-02\n"],
  ["2.5e10", "%.2e", "2.50e+1\n"],
  ["2.5e-10", "%.2e", "2.50e-1\n"],
  ["2.5", "%.3f", "2.5\n"],
])("csvstat retains upstream trailing-zero stripping: %s with %s", async (value, format, stdout) => {
  expect(await invoke(`n\n${value}\n`, ["-y0", "--max", "--decimal-format", format])).toEqual({ status: 0, stdout, stderr: "" });
});

test("csvstat replays frozen case 157 with the real portable locale", async () => {
  const item = reference.cases[157]!;
  expect(await invoke(item.stdin, item.argv, {
    limits: { ...defaultLimits, maxWork: 100_000, maxRetainedBytes: 1_000_000, maxOutputBytes: new TextEncoder().encode(item.stdout).length }
  })).toEqual({ status: item.status, stdout: item.stdout, stderr: item.stderr });
});

// Recorded csvkit 2.2.0, CPython 3.14.0, LC_ALL=C outputs.
test.each([
  ["9007199254740993", "9.01E+15\n", "9.007e+15\n"],
  ["-9007199254740993.9", "-9.01E+15\n", "-9.007e+15\n"],
  ["12.9999999999999999", "1.30E+01\n", "1.300e+01\n"],
  ["0.5", "5.00E-01\n", "5.000e-01\n"],
  ["10", "1.00E+01\n", "1.000e+01\n"],
  ["123.000", "1.23E+02\n", "1.230e+02\n"],
  ["2.5e10", "2.50E+1\n", "2.500e+1\n"],
  ["2.5e-10", "2.50E-1\n", "2.500e-1\n"],
  ["0.0625", "6.25E-02\n", "6.250e-02\n"],
  ["1e23", "1.00E+23\n", "1.000e+23\n"],
])("csvstat matches recorded uppercase and lowercase scientific outputs for %s", async (value, uppercase, lowercase) => {
  for (const [format, stdout] of [["%.2E", uppercase], ["%.3e", lowercase]] as const) {
    expect(await invoke(`x\n${value}\n`, ["-y0", "--max", "--decimal-format", format]))
      .toEqual({ status: 0, stdout, stderr: "" });
  }
});

test.each(["e", "E", "f"])("csvstat rejects excessive %s precision before allocation", async conversion => {
  const result = await invoke("n\n2.5\n", ["-y0", "--max", "--decimal-format", `%.10000${conversion}`], {
    limits: { ...defaultLimits, maxDecimalDigits: 16 }
  });
  expect(result.status).toBe(78);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("Decimal formatting budget exceeded");
});

describe.each(["e", "E"])("scientific conversion %s", conversion => {
  test.each([
    [{ maxWork: 500 }, "work budget exceeded"],
    [{ maxRetainedBytes: 4096 }, "retained byte budget exceeded"],
  ])("scientific formatting charges invocation budgets %j", async (limits, diagnostic) => {
    const result = await invoke("n\n2.5\n", ["-y0", "--max", "--decimal-format", `%.5000${conversion}`], { limits: { ...defaultLimits, ...limits } });
    expect(result.status).toBe(78);
    expect(result.stdout).toBe("");
    if (!("maxWork" in limits)) expect(result.stderr).toContain(diagnostic);
  });

  test("scientific formatting respects the finite output budget", async () => {
    const result = await invoke("n\n2.5\n", ["-y0", "--max", "--decimal-format", `%.5000${conversion}`], {
      limits: { ...defaultLimits, maxOutputBytes: 16 }
    });
    expect(result.status).toBe(78);
    expect(result.stdout).toBe("");
    expect(new TextEncoder().encode(result.stdout + result.stderr).length).toBeLessThanOrEqual(16);
  });

  test("scientific formatting preserves cancellation identity", async () => {
    const reason = new Error("cancel scientific formatting");
    await expect(invoke("n\n2.5\n", ["-y0", "--max", "--decimal-format", `%.5000${conversion}`], { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  });

  test("scientific formatting checks expansion before constructing powers", async () => {
    const result = await invoke("n\n2.5\n", ["-y0", "--max", "--decimal-format", `%.20${conversion}`], {
      limits: { ...defaultLimits, maxDecimalExponent: 10 }
    });
    expect(result).toEqual({ status: 78, stdout: "", stderr: "csvkit: unsupported or unqualified: Decimal formatting budget exceeded\n" });
  });

  test("scientific formatting charges characters before allocation and observes cancellation", () => {
    const controller = new AbortController();
    const reason = new Error("cancel while admitting formatting work");
    let steps = 0;
    expect(() => portableLocale.formatNumber("2.5", "C", `%.5000${conversion}`, false, {
      limits: defaultLimits, retain() {}, step(units = 1) {
        steps += units;
        if (steps >= 10) controller.abort(reason);
        controller.signal.throwIfAborted();
      }
    })).toThrow(reason);
    expect(steps).toBeGreaterThanOrEqual(10);
  });

  test("scientific output still rejects the newline beyond an exact finite byte budget", async () => {
    const result = await invoke("n\n0.025\n", ["-y0", "--max", "--decimal-format", `%.2${conversion}`], {
      limits: { ...defaultLimits, maxOutputBytes: 8 }
    });
    expect(result.status).toBe(78);
    expect(result.stdout).toBe("");
    expect(new TextEncoder().encode(result.stdout + result.stderr).length).toBeLessThanOrEqual(8);
  });
});

test.each([
  ["2.5", "%.0e", "2e+\n"],
  ["2.5e10", "%.0f", "25\n"],
])("csvstat admits the stripped output within its exact byte budget: %s with %s", async (value, format, stdout) => {
  expect(await invoke(`n\n${value}\n`, ["-y0", "--max", "--decimal-format", format], {
    limits: { ...defaultLimits, maxOutputBytes: stdout.length }
  })).toEqual({ status: 0, stdout, stderr: "" });
});

test("csvstat meters terminal zero stripping without a decimal point", async () => {
  for (const zeroes of [10, 20_000]) {
    const result = await invoke("n\n2.5\n", ["-y0", "--max", "--decimal-format", "%i"], {
      locale: { ...portableLocale, formatNumber: () => "1" + "0".repeat(zeroes) },
      limits: { ...defaultLimits, maxWork: 10_000 }
    });
    if (zeroes === 10) expect(result).toEqual({ status: 0, stdout: "1\n", stderr: "" });
    else expect(result).toMatchObject({ status: 78, stdout: "" });
  }
});
