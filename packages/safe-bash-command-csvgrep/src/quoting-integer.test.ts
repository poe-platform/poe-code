import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { CsvBudget, type CsvLimits } from "safe-bash-csv-engine";
import { csvgrep, parseCsvgrepArguments, type CsvgrepOptions } from "./command.js";
import { nativeSource } from "./test-filesystem.js";

async function invoke(args: string[], options?: CsvgrepOptions, limits: Partial<CsvLimits> = {}, input = "x\na\n") {
  let output = "", error = "", reads = 0;
  const context: CommandContext = {
    command: "csvgrep", args, cwd: "/vfs", env: {},
    signal: new AbortController().signal,
    fs: await nativeSource([], async function* () {}),
    stdin: (async function* () { reads++; yield new TextEncoder().encode(input); })(),
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { error += new TextDecoder().decode(bytes); } }
  };
  return { ...await csvgrep(context, options, { limits }), output, error, reads };
}

// csvkit 2.2.0 applies Python int() before checking choices 0 through 5.
for (const value of ["+0", "00", "-0", "0_0", " \t0\r\n", "\u0085\u00a00\u3000", "٠", "０", "𝟎"]) {
  test(`quoting normalizes ${JSON.stringify(value)} to SDK mode zero`, async () => {
    const actual = await invoke(["-cx", "-ma", `-u${value}`]);
    const sdk = await invoke([], { columns: "x", match: "a", dialect: { quoting: 0 } });
    assert.equal(actual.exitCode, 0, actual.error);
    assert.equal(actual.output, "x\na\n");
    assert.equal(actual.error, "");
    assert.equal(actual.output, sdk.output);
    assert.equal(actual.exitCode, sdk.exitCode);
    assert.equal(actual.accounting.retainedBytes, 0);
  });
}

test("quoting normalizes every supported mode and long/separate option forms", () => {
  for (const mode of [0, 1, 2, 3, 4, 5]) {
    for (const args of [["--quoting", ` +0_${mode} `], [`--quoting=+0${mode}`], ["-u", `0${mode}`]]) {
      const budget = new CsvBudget({}, new AbortController().signal);
      assert.equal(parseCsvgrepArguments(args, budget).dialect?.quoting, mode);
    }
  }
});

for (const value of ["", " ", "+", "0x0", "0e0", "0.0", "_0", "0_", "0__0", "+ 0", "²", "\u001c0", "\ufeff0", "-1", "6", "99", "9007199254740993"]) {
  test(`quoting rejects ${JSON.stringify(value)} before reading CSV`, async () => {
    const result = await invoke(["-cx", "-ma", `--quoting=${value}`]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.output, "");
    assert.equal(result.error, "error: Invalid quoting value\n");
    assert.equal(result.reads, 0);
    assert.equal(result.accounting.retainedBytes, 0);
  });
}

test("quoting normalization charges work without storage proportional to its numeric value", () => {
  const value = "0".repeat(4096);
  const budget = new CsvBudget({ work: value.length + 2, retainedBytes: 0 }, new AbortController().signal);
  assert.equal(parseCsvgrepArguments(["--quoting", value], budget).dialect?.quoting, 0);
  assert.ok(budget.accounting.work >= value.length);
  assert.equal(budget.accounting.retainedBytes, 0);
  assert.throws(() => parseCsvgrepArguments(["--quoting", value],
    new CsvBudget({ work: 20 }, new AbortController().signal)), /work limit exceeded/);
});

test("normalized quoting retains argument, work, input, field, and output limits", async () => {
  for (const limits of [{ argumentBytes: 4 }, { work: 1 }, { inputBytes: 1 }, { fieldBytes: 1 }, { outputBytes: 1 }]) {
    const result = await invoke(["-cx", "-maa", "-u+0"], undefined, limits, "x\naa\n");
    assert.equal(result.exitCode, 1, JSON.stringify(limits));
    assert.equal(result.accounting.retainedBytes, 0);
    if ("argumentBytes" in limits || "work" in limits) assert.equal(result.reads, 0);
  }
});
