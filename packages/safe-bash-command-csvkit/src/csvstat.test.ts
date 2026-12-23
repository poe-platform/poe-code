import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createReplayFile } from "./table/storage.js";
import { test } from "vitest";
import assert from "node:assert/strict";
import { execute, run, defaultLimits } from "./engine.js";
import { OwnedArguments } from "./argv.js";
import { utf8Codec } from "./codecs/utf8.js";
import type { CsvkitContext } from "./contracts.js";
import { portableLocale } from "./portable-locale.js";
import { csvstat } from "./commands/csvstat.js";
import reference from "../../../docs/csvkit/csvstat-reference.json" with { type: "json" };
import userReference from "../../../docs/csvkit/csvstat-user-reference.json" with { type: "json" };

async function invokeStat(input: string, argv: readonly string[], overrides: Partial<CsvkitContext> = {}, settings?: Readonly<Record<string, unknown>>) {
  let stdout = ""; let stderr = "";
  const backing = createMemoryFuseFileSystem();
  const cleanups: (() => Promise<void>)[] = [];
  const context: CsvkitContext = {
    argv: new OwnedArguments(argv.map(value => new TextEncoder().encode(value)), defaultLimits), cwd: "/",
    fs: { createReplayFile: ({ signal, retain }) => createReplayFile(backing, "/", signal, retain), readFile: async () => { throw new Error("unexpected read"); }, writeFile: async () => { throw new Error("unexpected write"); } },
    stdin: (async function* () { yield new TextEncoder().encode(input); })(), stdinIsDefault: false,
    stdout: { write: async bytes => { stdout += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
    stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
    terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 },
    env: {}, codecs: [utf8Codec], compression: [], databases: [],
    // Reference LC_ALL=C has no grouping and uses dot decimal punctuation.
    locale: { profile: "C", timezone: "UTC", formatNumber: (value, locale, format, grouping) => {
      assert.equal(locale, "C");
      const result = (reference.formats as Record<string, string>)[JSON.stringify([format, value, grouping])];
      assert.notEqual(result, undefined, `unmeasured locale formatting ${format} ${value} ${grouping}`);
      return result!;
    } },
    clock: { now: () => 0 }, limits: defaultLimits, signal: new AbortController().signal,
    registerCleanup: cleanup => { cleanups.push(cleanup); }, ...overrides
  };
  try {
    const status = settings ? await run({ command: "csvstat", settings }, context) : await execute("csvstat", context);
    return { stdout, stderr, status };
  } finally { await Promise.all(cleanups.map(cleanup => cleanup())); }
}

test("csvstat original regression computes a scalar sample mean", async () => {
  assert.deepEqual(await invokeStat("x\n2\n4\n", ["-y0", "--mean"], { locale: { profile: "C", timezone: "UTC", formatNumber: () => "3.000" } }), { stdout: "3\n", stderr: "", status: 0 });
});

test.each([
  ["0.5", "%08.2f", "00000.5\n"],
  ["-0.5", "%08.2f", "-0000.5\n"],
  ["10", "%08.2f", "00010\n"],
  ["9007199254740993", "%08.2f", "9007199254740992\n"],
  ["0.5", "%.2f", "0.5\n"],
])("csvstat strips trailing zeroes after formatting %s with %s", async (value, format, stdout) => {
  for (const maxOutputBytes of [stdout.length - 1, stdout.length]) {
    const result = await invokeStat(`x\n${value}\n`, ["-y0", "--max", "--decimal-format", format], {
      locale: portableLocale, limits: { ...defaultLimits, maxOutputBytes }
    });
    assert.equal(result.status, maxOutputBytes === stdout.length ? 0 : 78);
    assert.equal(result.stdout, maxOutputBytes === stdout.length ? stdout : "");
    assert.ok(new TextEncoder().encode(result.stdout + result.stderr).length <= maxOutputBytes);
  }
});

test("csvstat SDK applies zero-filled decimal width", async () => {
  assert.deepEqual(await invokeStat("x\n0.5\n", [], { locale: portableLocale }, {
    sniff_limit: 0, max_only: true, decimal_format: "%08.2f"
  }), { status: 0, stdout: "00000.5\n", stderr: "" });
});

// Recorded csvkit 2.2.0 / CPython 3.14.0, LC_ALL=C.
test.each([
  ["9007199254740993", "%d", "9007199254740993\n"],
  ["-9007199254740993.9", "%i", "-9007199254740993\n"],
  ["12.9999999999999999", "%d", "12\n"],
])("csvstat truncates exact Decimal %s with %s", async (value, format, stdout) => {
  assert.deepEqual(await invokeStat(`x\n${value}\n`, ["-y0", "--max", "--decimal-format", format], {
    locale: portableLocale
  }), { status: 0, stdout, stderr: "" });
});

test("csvstat SDK preserves exact integer formatting", async () => {
  assert.deepEqual(await invokeStat("x\n9007199254740993\n", [], { locale: portableLocale }, {
    sniff_limit: 0, max_only: true, decimal_format: "%i"
  }), { status: 0, stdout: "9007199254740993\n", stderr: "" });
});

test.each([
  { maxWork: 1 }, { maxRetainedBytes: 1 }, { maxDecimalDigits: 8 },
  { maxDecimalExponent: 8 }, { maxOutputBytes: 8 }
])("csvstat integer formatting preserves finite limits %j", async limits => {
  const result = await invokeStat("x\n1e23\n", ["-y0", "--max", "--decimal-format", "%d"], {
    locale: portableLocale, limits: { ...defaultLimits, ...limits }
  });
  assert.equal(result.status, 78);
  assert.equal(result.stdout, "");
});

test("csvstat integer output accounts for the final newline", async () => {
  for (const maxOutputBytes of [16, 17]) {
    const result = await invokeStat("x\n9007199254740993\n", ["-y0", "--max", "--decimal-format", "%i"], {
      locale: portableLocale, limits: { ...defaultLimits, maxOutputBytes }
    });
    assert.equal(result.status, maxOutputBytes === 17 ? 0 : 78);
    assert.equal(result.stdout, maxOutputBytes === 17 ? "9007199254740993\n" : "");
    assert.ok(new TextEncoder().encode(result.stdout + result.stderr).length <= maxOutputBytes);
  }
});

test("csvstat median preserves failures from all Agate percentile boundaries", async () => {
  assert.deepEqual(await invokeStat("x\n-Infinity\n-Infinity\n-Infinity\nInfinity\nInfinity\n", ["-y0", "--median"]), {
    stdout: "None\n", stderr: "", status: 0
  });
  assert.deepEqual(await invokeStat("x\n-Infinity\n-Infinity\nInfinity\n", ["-y0", "--median"]), {
    stdout: "-Infinity\n", stderr: "", status: 0
  });
});

test("csvstat max precision skips finite Decimals overflowing Agate's float finiteness check", async () => {
  for (const input of ["x\n1e10000\n2e10000\n", "x\n1e309\n-1e309\n"]) {
    assert.deepEqual(await invokeStat(input, ["-y0", "--max-precision"]), { stdout: "0\n", stderr: "", status: 0 });
  }
  assert.deepEqual(await invokeStat("x\n1e309\n0.125\n", ["-y0", "--max-precision"]), { stdout: "3\n", stderr: "", status: 0 });
});

for (const [index, item] of reference.cases.entries()) {
  test(`csvstat frozen original differential ${index}`, async () => {
    assert.deepEqual(await invokeStat(item.stdin, item.argv), { stdout: item.stdout, stderr: item.stderr, status: item.status });
  });
}

for (const [index, item] of userReference.cases.entries()) {
  test(`csvstat user numeric/Unicode/temporal original differential ${index}`, async () => {
    assert.deepEqual(await invokeStat(item.stdin, item.argv), { stdout: item.stdout, stderr: item.stderr, status: item.status });
  });
}

test("csvstat exact source flags are collision free with indent and all operations", () => {
  const expected = "-h --help -d --delimiter -t --tabs -q --quotechar -u --quoting -b --no-doublequote -p --escapechar -z --maxfieldsize -e --encoding -L --locale -S --skipinitialspace --blanks --null-value --date-format --datetime-format --no-leading-zeroes -H --no-header-row -K --skip-lines -v --verbose -l --linenumbers --add-bom --zero -V --version --csv --json -i --indent -n --names -c --columns --type --nulls --non-nulls --unique --min --max --sum --mean --median --stdev --len --max-precision --freq --freq-count --count --decimal-format -G --no-grouping-separator -y --snifflimit -I --no-inference".split(" ").sort();
  const actual = csvstat.actions.flatMap(action => action.optionStrings).sort();
  assert.deepEqual(actual, expected);
  assert.equal(new Set(actual).size, actual.length);
  assert.equal(csvstat.actions.find(action => action.optionStrings.some(flag => flag === "-i"))?.dest, "indent");
});

test("csvstat SDK preserves engine selection, locale profile and grouping injection", async () => {
  const calls: unknown[] = [];
  assert.deepEqual(await invokeStat("x\n2000\n4000\n", [], {
    locale: { profile: "frozen-de", timezone: "UTC", formatNumber: (value, locale, format, grouping) => {
      calls.push([value, locale, format, grouping]); return "3.000,000";
    } }
  }, { mean_only: true, sniff_limit: 0, decimal_format: "%.3f", no_grouping_separator: false }), { stdout: "3.000,\n", stderr: "", status: 0 });
  assert.deepEqual(calls, [["3000", "frozen-de", "%.3f", true]]);
});

test("csvstat preserves formatter error identity even for a calculation-like message", async () => {
  const failure = new Error("mixed datetime offsets");
  await assert.rejects(invokeStat("x\n2\n4\n", ["-y0", "--mean"], {
    locale: { profile: "C", timezone: "UTC", formatNumber: () => { throw failure; } }
  }), error => error === failure);
});

for (const item of reference.cases.filter(item => item.stdin === reference.cases[118]!.stdin &&
  (item.argv.includes("--max") || item.argv.includes("--csv")))) {
  test.each([false, true])(`csvstat real C locale matches frozen ${item.argv.join(" ")} (no grouping %s)`, async noGrouping => {
    const argv = noGrouping ? [...item.argv, "-G"] : item.argv;
    assert.deepEqual(await invokeStat(item.stdin, argv, {
      locale: portableLocale,
      limits: { ...defaultLimits, maxWork: 100_000, maxRetainedBytes: 256_000, maxOutputBytes: item.stdout.length }
    }), { stdout: item.stdout, stderr: item.stderr, status: item.status });
  });
}

test("csvstat real C locale rejects output beyond the finite byte budget", async () => {
  const item = reference.cases[118]!;
  const maxOutputBytes = item.stdout.length - 1;
  const result = await invokeStat(item.stdin, item.argv, {
    locale: portableLocale,
    limits: { ...defaultLimits, maxWork: 100_000, maxRetainedBytes: 256_000, maxOutputBytes }
  });
  assert.equal(result.status, 78);
  assert.ok(new TextEncoder().encode(result.stdout + result.stderr).byteLength <= maxOutputBytes);
  assert.notEqual(result.stdout, item.stdout);
});

test.each([
  ["bad", "bad\n"],
  ["", "\n"],
  ["literal text 😀", "literal text 😀\n"],
  ["literal.00", "literal\n"],
  ["%.3f", "2.5\n"]
])("csvstat real portable locale accepts decimal format %j", async (format, stdout) => {
  assert.deepEqual(await invokeStat("n\n2.5\n", ["-y0", "--max", "--decimal-format", format], {
    locale: portableLocale
  }), { status: 0, stdout, stderr: "" });
});

test("csvstat replays frozen literal format case 158 with the real portable locale", async () => {
  const item = reference.cases[158]!;
  assert.deepEqual(await invokeStat(item.stdin, item.argv, {
    locale: portableLocale,
    limits: { ...defaultLimits, maxWork: 100_000, maxOutputBytes: new TextEncoder().encode(item.stdout).length }
  }), { status: item.status, stdout: item.stdout, stderr: item.stderr });
});

test.each(["%q", "%.xf", "%.3f %.3f"])("csvstat retains conversion validation for %s", async format => {
  const result = await invokeStat("n\n2.5\n", ["-y0", "--max", "--decimal-format", format], { locale: portableLocale });
  assert.equal(result.status, 78);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.startsWith("csvkit: unsupported or unqualified:"));
});

test.each(["bad", "😀"])("csvstat admits literal %s by UTF-8 output bytes", async format => {
  const outputBytes = new TextEncoder().encode(format + "\n").length;
  for (const maxOutputBytes of [outputBytes - 1, outputBytes]) {
    const result = await invokeStat("n\n2.5\n", ["-y0", "--max", "--decimal-format", format], {
      locale: portableLocale, limits: { ...defaultLimits, maxOutputBytes }
    });
    assert.equal(result.status, maxOutputBytes === outputBytes ? 0 : 78);
    assert.equal(result.stdout, maxOutputBytes === outputBytes ? format + "\n" : "");
    assert.ok(new TextEncoder().encode(result.stdout + result.stderr).length <= maxOutputBytes);
  }
});

test("csvstat does not publish a literal beyond the remaining output budget", async () => {
  const first = "  1. a: bad\n";
  const result = await invokeStat("a,b\n2.5,3.5\n", ["-y0", "--max", "--decimal-format", "bad"], {
    locale: portableLocale, limits: { ...defaultLimits, maxOutputBytes: first.length + 2 }
  });
  assert.equal(result.status, 78);
  assert.equal(result.stdout, first);
  assert.ok(new TextEncoder().encode(result.stdout + result.stderr).length <= first.length + 2);
});

test("csvstat charges literal output against the work budget", async () => {
  const result = await invokeStat("n\n2.5\n", ["-y0", "--max", "--decimal-format", "x".repeat(2000)], {
    locale: portableLocale, limits: { ...defaultLimits, maxWork: 1000 }
  });
  assert.equal(result.status, 78);
  assert.equal(result.stdout, "");
});

test("csvstat awaits literal output sink backpressure", async () => {
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const writes: string[] = [];
  let completed = false;
  const pending = invokeStat("a,b\n2.5,3.5\n", ["-y0", "--max", "--decimal-format", "bad"], {
    locale: portableLocale,
    stdout: { write: async bytes => {
      writes.push(new TextDecoder().decode(bytes));
      entered();
      await blocked;
    } }
  }).then(result => { completed = true; return result; });
  try {
    await started;
    await Promise.resolve();
    assert.deepEqual(writes, ["  1. a: bad\n"]);
    assert.equal(completed, false);
  } finally { release(); }
  assert.equal((await pending).status, 0);
  assert.deepEqual(writes, ["  1. a: bad\n", "  2. b: bad\n"]);
});
