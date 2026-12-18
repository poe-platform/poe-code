import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, test, vi } from "vitest";
import { OwnedArguments } from "./argv.js";
import { utf8Codec } from "./codecs/utf8.js";
import type { CsvkitContext, CsvkitLimits } from "./contracts.js";
import { defaultLimits, execute, run } from "./engine.js";
import { portableLocale } from "./portable-locale.js";
import { Decimal } from "./types/decimal.js";
import { createReplayFile, type ReplayFile } from "./table/storage.js";

async function sum(input: string, limits: Partial<CsvkitLimits> = {}, sdk = false, locale = portableLocale, overrides: Partial<CsvkitContext> = {}) {
  let stdout = "", stderr = "";
  const conversions: number[] = [];
  const original = BigInt.prototype.toString;
  const stringify = vi.spyOn(BigInt.prototype, "toString").mockImplementation(function (this: bigint, radix?: number) {
    const result = original.call(this, radix);
    conversions.push(result.length);
    return result;
  });
  const cleanups: (() => Promise<void>)[] = [];
  const context: CsvkitContext = {
    argv: new OwnedArguments(["-y0", "--sum"].map(value => new TextEncoder().encode(value)), defaultLimits),
    cwd: "/", fs: {
      readFile: async () => { throw new Error("unexpected read"); },
      writeFile: async () => { throw new Error("unexpected write"); }
    },
    stdin: (async function* () { yield new TextEncoder().encode(input); })(), stdinIsDefault: false,
    stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
    terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 },
    env: {}, codecs: [utf8Codec], compression: [], databases: [], locale,
    clock: { now: () => 0 }, limits: { ...defaultLimits, ...limits }, signal: new AbortController().signal,
    registerCleanup: cleanup => { cleanups.push(cleanup); }, ...overrides
  };
  try {
    const status = sdk ? await run({ command: "csvstat", settings: { sniff_limit: 0, sum_only: true } }, context) : await execute("csvstat", context);
    return { status, stdout, stderr, conversions };
  } finally {
    stringify.mockRestore();
    await Promise.all(cleanups.map(cleanup => cleanup()));
  }
}

// The decoder now admits an 8 KiB window before aggregation starts.
const memoryLimit = { maxRetainedBytes: 8192 + 4096 };

test.each([false, true])("sum admits aligned arithmetic before expansion (SDK %s)", async sdk => {
  for (const limits of [memoryLimit, { maxWork: 2048 }]) {
    const formatNumber = vi.fn(() => "2");
    const result = await sum("n\n1e2048\n1e-2048\n", { ...limits, maxOutputBytes: 64 }, sdk, { ...portableLocale, formatNumber });
    expect(result.status).toBe(78);
    expect(result.stdout).toBe("");
    expect(formatNumber).not.toHaveBeenCalled();
    expect(Math.max(...result.conversions)).toBeLessThan(128);
    expect(await sum("n\n1\n2\n", limits, sdk)).toMatchObject({ status: 0, stdout: "3\n", stderr: "" });
  }
});

test("sum keeps large valid exponents and precision-28 rounding with unlimited budgets", async () => {
  const formatNumber = vi.fn((value: string) => value);
  const result = await sum("n\n1e2048\n1e-2048\n", {}, false, { ...portableLocale, formatNumber });
  expect(result).toMatchObject({ status: 0, stdout: "1.000000000000000000000000000E+2048\n", stderr: "" });
  expect(formatNumber).toHaveBeenCalledOnce();
});


test("sum charges successive additions to one cumulative work budget", async () => {
  const locale = { ...portableLocale, formatNumber: () => "2" };
  const limits = { maxWork: 4096 };
  expect(await sum("n\n1e128\n1e-128\n", limits, false, locale)).toMatchObject({ status: 0, stdout: "2\n" });
  const repeated = await sum("n\n" + "1e128\n1e-128\n".repeat(4), limits, false, locale);
  expect(repeated).toMatchObject({ status: 78, stdout: "" });
  expect(Math.max(...repeated.conversions)).toBeLessThan(limits.maxWork);
});

test.each([false, true])("sum closes replay files on arithmetic refusal (cancelled %s)", async cancelled => {
  const backing = createMemoryFuseFileSystem();
  const files: ReplayFile[] = [];
  const controller = new AbortController();
  const reason = new Error("cancel arithmetic");
  const original = Decimal.prototype.add;
  const add = vi.spyOn(Decimal.prototype, "add").mockImplementation(function (this: Decimal, other, budget) {
    if (cancelled) controller.abort(reason);
    return original.call(this, other, budget);
  });
  const bigint = vi.spyOn(globalThis, "BigInt");
  const formatNumber = vi.fn(() => "2");
  try {
    const operation = sum("n\n1e2048\n1e-2048\n", { maxWork: 8192 }, false, { ...portableLocale, formatNumber }, {
      signal: controller.signal,
      fs: {
        readFile: async () => { throw new Error("unexpected read"); },
        writeFile: async () => { throw new Error("unexpected write"); },
        async createReplayFile({ signal, retain }) {
          const file = await createReplayFile(backing, "/", signal, retain);
          vi.spyOn(file, "close");
          files.push(file);
          return file;
        }
      }
    });
    if (cancelled) await expect(operation).rejects.toBe(reason);
    else expect(await operation).toMatchObject({ status: 78, stdout: "" });
    expect(add).toHaveBeenCalled();
    expect(bigint).not.toHaveBeenCalledWith(2048);
    expect(formatNumber).not.toHaveBeenCalled();
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(file.close).toHaveBeenCalledOnce();
  } finally {
    add.mockRestore();
    bigint.mockRestore();
    for (const file of files) vi.mocked(file.close).mockRestore();
  }
});
