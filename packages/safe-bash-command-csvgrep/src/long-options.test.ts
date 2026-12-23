import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { CsvBudget, type CsvLimits } from "safe-bash-csv-engine";
import { csvgrep, parseCsvgrepArguments } from "./command.js";
import { nativeSource } from "./test-filesystem.js";

async function invoke(args: string[], limits: Partial<CsvLimits> = {}) {
  let output = "", error = "", reads = 0;
  const context: CommandContext = {
    command: "csvgrep", args, cwd: "/vfs", env: {},
    signal: new AbortController().signal,
    fs: await nativeSource([], async function* () {}),
    stdin: (async function* () { reads++; yield new TextEncoder().encode("x\na\n"); })(),
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { error += new TextDecoder().decode(bytes); } }
  };
  return { ...await csvgrep(context, undefined, { limits }), output, error, reads };
}

// Recorded csvkit 2.2.0 argparse behavior: unique long prefixes are accepted.
test("unique long options accept separate values, attached values, and booleans", async () => {
  for (const [args, output] of [
    [["--col", "x", "--mat", "a"], "x\na\n"],
    [["--col=x", "--mat=a"], "x\na\n"],
    [["--nam"], "  1: x\n"],
    [["--columns=x", "--match=a", "--no-d", "--del=,"], "x\na\n"],
    [["--col=x", "--mat=a", "--skip-l=0", "--skipi"], "x\na\n"]
  ] as const) {
    const result = await invoke([...args]);
    assert.equal(result.exitCode, 0, result.error);
    assert.equal(result.output, output);
    assert.equal(result.error, "");
    assert.equal(result.reads, 1);
    assert.equal(result.accounting.retainedBytes, 0);
  }
});

test("ambiguous, unknown, and malformed prefixes fail before reading stdin", async () => {
  for (const args of [["--no"], ["--no=a"], ["--skip"], ["--quot"], ["--unknown"],
    ["--match-more=a"], ["--nam=yes"], ["--no-d=yes"], ["--col"], ["--col", "--mat=a"]]) {
    const result = await invoke(args);
    assert.equal(result.exitCode, 2, JSON.stringify(args));
    assert.equal(result.output, "");
    assert.ok(result.error.startsWith("error: "), result.error);
    assert.equal(result.reads, 0);
  }
});

// Recorded csvkit 2.2.0 diagnostics, with the command's standard error prefix.
for (const [flag, candidates] of [
  ["--q", "--quotechar, --quoting"],
  ["--no", "--no-doublequote, --no-header-row"],
  ["--s", "--skipinitialspace, --skip-lines"],
  ["--n", "--no-doublequote, --no-header-row, --names"],
  ["--e", "--escapechar, --encoding"],
  ["--m", "--maxfieldsize, --match"],
  ["--a", "--add-bom, --any-match"]
] as const) {
  test(`${flag} lists every candidate in native declaration order before input`, async () => {
    for (const raw of [flag, `${flag}=0`]) {
      const result = await invoke([raw]);
      assert.equal(result.exitCode, 2);
      assert.equal(result.output, "");
      assert.equal(result.error, `error: ambiguous option: ${raw} could match ${candidates}\n`);
      assert.equal(result.reads, 0);
      assert.equal(result.accounting.inputBytes, 0);
      assert.equal(result.accounting.retainedBytes, 0);
    }
  });
}

test("prefix resolution preserves exact options, value text, and literal operands", () => {
  for (const args of [["--columns", "x", "--match=--no"], ["--col=x", "--mat=--no"]]) {
    const budget = new CsvBudget({}, new AbortController().signal);
    assert.deepEqual(parseCsvgrepArguments(args, budget), { columns: "x", match: "--no", dialect: {} });
  }
  const budget = new CsvBudget({}, new AbortController().signal);
  assert.equal(parseCsvgrepArguments(["--", "--no"], budget).filePath, "--no");
});

test("verbose and version prefixes reject ambiguity and boolean values before input", async () => {
  for (const flag of ["--v", "--ve", "--ver", "--verbose=yes", "--verb=yes"]) {
    const result = await invoke([flag, "-n"]);
    assert.equal(result.exitCode, 2, flag);
    assert.equal(result.output, "");
    assert.equal(result.error, flag.includes("=")
      ? "error: --verbose does not accept a value\n"
      : `error: ambiguous option: ${flag} could match --verbose, --version\n`);
    assert.equal(result.reads, 0);
  }
  const version = await invoke(["--vers"]);
  assert.equal(version.exitCode, 0);
  assert.equal(version.output, "csvgrep 2.2.0\n");
  assert.equal(version.reads, 0);
});

test("long option matching retains argument admission and charges bounded work", async () => {
  const result = await invoke(["--col=x", "--mat=a"], { argumentBytes: 4 });
  assert.equal(result.exitCode, 1);
  assert.equal(result.reads, 0);
  assert.match(result.error, /argumentBytes limit/);
  assert.throws(() => parseCsvgrepArguments(["--col=x"],
    new CsvBudget({ work: 1 }, new AbortController().signal)), { code: "LIMIT" });
  const work: number[] = [];
  for (const length of [64, 4096]) {
    const budget = new CsvBudget({}, new AbortController().signal);
    assert.throws(() => parseCsvgrepArguments(["--" + "x".repeat(length)], budget), { code: "ARGUMENT" });
    work.push(budget.accounting.work);
  }
  assert.ok(work[0]! > 1);
  assert.equal(work[0], work[1], "matching scans only the fixed supported option set");
});
