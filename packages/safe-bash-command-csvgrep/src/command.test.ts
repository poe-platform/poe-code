import { nativeSource } from './test-filesystem.js';
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext, InvocationCleanup } from "safe-bash-contracts/command";
import { csvgrep, createCsvgrepCommand, parseCsvgrepArguments } from "./index.js";
import { CsvBudget, CsvError } from "safe-bash-csv-engine";
const encoder = new TextEncoder();
async function fixture(args: readonly string[], input: string, files: Record<string, string> = {}) {
  const out: number[] = [],
    err: number[] = [],
    cleanups: InvocationCleanup[] = [];
  const controller = new AbortController();
  let closed = 0,
    reads = 0;
  const context: CommandContext = {
    command: "csvgrep",
    args,
    stdin: (async function* () {
      try {
        yield encoder.encode(input);
      } finally {
        closed++;
      }
    })(),
    stdout: {
      async write(bytes) {
        out.push(...bytes);
      }
    },
    stderr: {
      async write(bytes) {
        err.push(...bytes);
      }
    },
    cwd: "/vfs",
    env: { PYTHONIOENCODING: "ascii" },
    signal: controller.signal,
    fs: await nativeSource(Object.keys(files), path => {
      reads++;
      return (async function* () { yield encoder.encode(files[path]!); })();
    }),
    registerCleanup(c) {
      cleanups.push(c);
    }
  };
  return {
    context,
    controller,
    cleanups,
    out,
    err,
    closed: () => closed,
    reads: () => reads,
    text: () => new TextDecoder().decode(Uint8Array.from(out)),
    error: () => new TextDecoder().decode(Uint8Array.from(err))
  };
}
const base = "x,y,id\na,a,1\na,b,2\nb,a,3\nb,b,4\n";
// Recorded csvkit 2.2.0 / agate 1.14.2 on CPython 3.12.3.
test("numeric substring failure preserves the TypeError diagnostic and partial stdout", async () => {
  const f = await fixture(["-u", "2", "-c", "1", "-m", "0"], '"x","y"\n0,"a"\n"0","b"\n');
  const result = await csvgrep(f.context);
  assert.equal(result.exitCode, 1);
  assert.equal(f.text(), "x,y\n");
  assert.equal(f.error(), "TypeError: argument of type 'float' is not iterable\n");
  assert.equal(f.closed(), 1);
  assert.equal(f.reads(), 0);
  assert.equal(result.accounting.retainedBytes, 0);
});

// Recorded csvkit 2.2.0 output: verbosity leaves successful CSV and names unchanged.
test("verbose flags preserve filtering, names, grouped options, and BOM bytes", async () => {
  for (const [args, output] of [
    [["-v", "-c", "city", "-m", "York"], "name,city\nAda,York\n"],
    [["--verbose", "-c", "city", "-m", "York"], "name,city\nAda,York\n"],
    [["--verb", "-ccity", "-mYork"], "name,city\nAda,York\n"],
    [["-viccity", "-mYork"], "name,city\nJoe,Paris\n"],
    [["-v", "-n"], "  1: name\n  2: city\n"],
    [["--verbose", "-n"], "  1: name\n  2: city\n"],
    [["-nv", "--add-bom"], "\ufeff  1: name\n  2: city\n"],
    [["--verbose", "--add-bom", "-ccity", "-mYork"], "\ufeffname,city\nAda,York\n"]
  ] as const) {
    const f = await fixture(args, "\ufeffname,city\nAda,York\nJoe,Paris\n");
    const result = await csvgrep(f.context);
    assert.equal(result.exitCode, 0, `${args.join(" ")}: ${f.error()}`);
    assert.deepEqual(Uint8Array.from(f.out), encoder.encode(output));
    assert.equal(f.error(), "");
    assert.equal(result.accounting.retainedBytes, 0);
    assert.equal(f.closed(), 1);
  }
});

test("verbose SDK option preserves success and virtual diagnostics", async () => {
  for (const sdk of [false, true]) for (const invalid of [false, true]) {
    const f = await fixture(["--verbose", "-ccity", ...(invalid ? ["-r("] : ["-mYork"])],
      "name,city\nAda,York\nJoe,Paris\n");
    const result = await csvgrep(f.context, sdk ? {
      verbose: true, columns: "city", ...(invalid ? { regex: "(" } : { match: "York" })
    } : undefined);
    assert.equal(result.exitCode, invalid ? 1 : 0);
    assert.equal(f.text(), invalid ? "" : "name,city\nAda,York\n");
    assert.equal(f.error(), invalid ? "error: missing ), unterminated subpattern at position 0\n" : "");
  }
});

test("help documents both verbose spellings and virtual diagnostics", async () => {
  const f = await fixture(["--help"], "");
  assert.equal((await csvgrep(f.context)).exitCode, 0);
  assert.ok(f.text().includes("-v, --verbose"));
  assert.ok(f.text().includes("virtual diagnostics"));
});

test("CLI and SDK use the shared parser for incomplete repetition braces", async () => {
  for (const sdk of [false, true]) {
    const valid = await fixture(["-cx", "-ra{1"], "x\na{1\na\n");
    const result = sdk
      ? await csvgrep(valid.context, { columns: "x", regex: "a{1" })
      : await createCsvgrepCommand().execute(valid.context);
    assert.equal(result.exitCode, 0, valid.error());
    assert.equal(valid.text(), "x\na{1\n");
    assert.equal(valid.error(), "");
    assert.equal(result.accounting.retainedBytes, 0);

    const invalid = await fixture(["-cx", "-ra{2,1}"], "x\naa\n");
    const failure = sdk
      ? await csvgrep(invalid.context, { columns: "x", regex: "a{2,1}" })
      : await createCsvgrepCommand().execute(invalid.context);
    assert.equal(failure.exitCode, 1);
    assert.equal(invalid.text(), "");
    assert.notEqual(invalid.error(), "");
    assert.equal(failure.accounting.retainedBytes, 0);
  }
});

test("CLI and SDK filter literal closing brackets and preserve unclosed-class diagnostics", async () => {
  for (const sdk of [false, true]) {
    const valid = await fixture(["-cx", "-r]"], "x\n]\na\n");
    const result = sdk
      ? await csvgrep(valid.context, { columns: "x", regex: "]" })
      : await createCsvgrepCommand().execute(valid.context);
    assert.equal(result.exitCode, 0, valid.error());
    assert.equal(valid.text(), "x\n]\n");
    assert.equal(valid.error(), "");
    assert.equal(result.accounting.retainedBytes, 0);

    const invalid = await fixture(["-cx", "-r["], "x\n]\na\n");
    const failure = sdk
      ? await csvgrep(invalid.context, { columns: "x", regex: "[" })
      : await createCsvgrepCommand().execute(invalid.context);
    assert.equal(failure.exitCode, 1);
    assert.equal(invalid.text(), "");
    assert.equal(invalid.error(), "error: unterminated character set\n");
    assert.equal(failure.accounting.retainedBytes, 0);
  }
});

test("Python input codecs filter named files and stdin without modifying input", async () => {
  for (const [encoding, hex, match] of [
    ["utf-16", "fffe6e0061006d0065000a00e9000a0078000a00", "é"],
    ["cp1252", "6e616d650ae9800a780a", "é€"],
    ["utf-8", "6e616d650ac3a90a780a", "é"],
    ["latin1", "6e616d650ae90a780a", "é"],
  ] as const) for (const file of [false, true]) for (const sdk of [false, true]) {
    const bytes = Buffer.from(hex, "hex"), original = Buffer.from(bytes);
    const f = await fixture(["-c", "name", "-m", match, "-e", encoding, ...(file ? ["data"] : [])], "");
    const source = async function* () { for (const byte of bytes) yield Uint8Array.of(byte); };
    const context = { ...f.context, stdin: source(), fs: file ? await nativeSource(["/vfs/data"], source) : f.context.fs };
    const result = await csvgrep(context, sdk ? {
      columns: "name", match, dialect: { encoding }, ...(file ? { filePath: "data" } : {})
    } : undefined);
    assert.equal(result.exitCode, 0, f.error());
    assert.equal(f.text(), `name\n${match}\n`);
    assert.equal(f.error(), "");
    assert.equal(result.accounting.retainedBytes, 0);
    assert.deepEqual(bytes, original);
  }
});
// csvkit 2.2.0 parse_column_identifiers contract: inclusive endpoints, omitted starts
// default to 1 even with --zero, and reversed ranges select no columns.
for (const [columns, flags, expected] of [
  ["1-", [], "a,a\n"],
  ["1:2", [], "a,a\n"],
  ["1-2", [], "a,a\n"],
  ["x,y", [], "a,a\n"],
  ["2-1", [], "a,a\na,b\nb,a\nb,b\n"],
  ["2-1", ["-a"], ""],
  ["2-1", ["-i"], ""],
  ["2-1", ["-a", "-i"], "a,a\na,b\nb,a\nb,b\n"],
  ["-1", ["--zero"], "a,a\nb,a\n"],
  [":1", ["--zero"], "a,a\nb,a\n"],
  ["0:1", ["--zero"], "a,a\n"],
  ["1-", ["-l"], "1,a,a\n"],
] as const) test(`csvkit column range ${columns} ${flags.join(" ")}`, async () => {
  const f = await fixture(["-c", columns, "-m", "a", ...flags], "x,y\na,a\na,b\nb,a\nb,b\n");
  const result = await csvgrep(f.context);
  assert.equal(result.exitCode, 0, f.error());
  const header = flags.some(flag => flag === "-l") ? "line_numbers,x,y\n" : "x,y\n";
  assert.equal(f.text(), header + expected);
  assert.equal(f.error(), "");
  assert.equal(result.accounting.retainedBytes, 0);
  assert.equal(f.reads(), 0);
  assert.equal(f.closed(), 1);
});

// Recorded csvkit 2.2.0 diagnostics; CLI and SDK use the same renderer.
test("CLI and SDK preserve column diagnostics and valid open ranges", async () => {
  for (const sdk of [false, true]) for (const [columns, status, output, error] of [
    ["1:", 0, "x,y\na,a\n", ""],
    ["1:3", 1, "", "ColumnIdentifierError: Column 3 is invalid. The last column is 'y' at index 2.\n"],
    ["1-3", 1, "", "ColumnIdentifierError: Column 3 is invalid. The last column is 'y' at index 2.\n"],
    ["3", 1, "", "ColumnIdentifierError: Column 3 is invalid. The last column is 'y' at index 2.\n"],
    ["missing", 1, "", "ColumnIdentifierError: Column 'missing' is invalid. It is neither an integer nor a column name. Column names are: 'x', 'y'\n"],
  ] as const) {
    const f = await fixture(["-c", columns, "-m", "a"], "x,y\na,a\na,b\n");
    const result = sdk
      ? await csvgrep(f.context, { columns, match: "a" })
      : await createCsvgrepCommand().execute(f.context);
    assert.equal(result.exitCode, status);
    assert.equal(f.text(), output);
    assert.equal(f.error(), error);
    assert.equal(result.accounting.retainedBytes, 0);
    assert.equal(f.closed(), 1);
  }
});

test("empty input emits LF for filtering and fails names with CLI/SDK parity", async () => {
  for (const file of [false, true]) for (const sdk of [false, true]) {
    for (const mode of ["filter", "headerless", "names"] as const) {
      const names = mode === "names", headerless = mode === "headerless";
      const args = names ? ["--names"] : ["-c1", "-mAda", ...(headerless ? ["-H"] : [])];
      const f = await fixture([...args, ...(file ? ["data"] : [])], "", { "/vfs/data": "" });
      const result = await csvgrep(f.context, sdk ? {
        ...(names ? { names: true } : { columns: "1", match: "Ada", headerless }),
        ...(file ? { filePath: "data" } : {})
      } : undefined);
      assert.equal(result.exitCode, names ? 1 : 0);
      assert.equal(f.text(), names ? "" : "\n");
      assert.equal(f.error(), names ? "StopIteration: \n" : "");
      assert.equal(result.accounting.retainedBytes, 0);
      assert.equal(f.reads(), file ? 1 : 0);
    }
  }
});
// Recorded csvkit 2.2.0 output: an absent first record has no traceback,
// while a header terminated by EOF still supplies names.
test("names distinguishes empty input from an EOF header with output flags", async () => {
  for (const [flags, options, header] of [
    [[], {}, "  1: name\n  2: city\n"],
    [["--zero"], { zero: true }, "  0: name\n  1: city\n"],
    [["-l"], { lineNumbers: true }, "  1: name\n  2: city\n"],
    [["--add-bom"], { addBom: true }, "\ufeff  1: name\n  2: city\n"],
    [["--zero", "-l", "--add-bom"], { zero: true, lineNumbers: true, addBom: true },
      "\ufeff  0: name\n  1: city\n"]
  ] as const) for (const input of ["", "name,city"]) for (const sdk of [false, true]) {
    const f = await fixture(["-n", ...flags], input);
    const result = await csvgrep(f.context, sdk ? { names: true, ...options } : undefined);
    const output = input ? header : flags.some(flag => flag === "--add-bom") ? "\ufeff" : "";
    const error = input ? "" : "StopIteration: \n";
    assert.equal(result.exitCode, input ? 0 : 1);
    assert.deepEqual(f.out, [...encoder.encode(output)]);
    assert.equal(f.error(), error);
    assert.equal(result.accounting.outputBytes, encoder.encode(output + error).length);
    assert.equal(result.accounting.retainedBytes, 0);
    assert.equal(f.closed(), 1);
  }
});
test("empty-input output and diagnostics respect output quotas", async () => {
  for (const args of [["-c1", "-mAda"], ["--names"]]) {
    const f = await fixture(args, "");
    const result = await csvgrep(f.context, undefined, { limits: { outputBytes: 0 } });
    assert.equal(result.exitCode, 1);
    assert.equal(f.text(), "");
    assert.equal(f.error(), "");
    assert.equal(result.accounting.outputBytes, 0);
  }
});
test("line numbers preserve data positions and named access with CLI/SDK parity", async () => {
  for (const [flags, columns, zero, headerless, match, expected] of [
    [["-l"], "1", false, false, "Ada", "line_numbers,name,n\n1,Ada,1\n"],
    [["--linenumbers"], "1", false, false, "Ada", "line_numbers,name,n\n1,Ada,1\n"],
    [["-l", "--zero"], "0", true, false, "Ada", "line_numbers,name,n\n1,Ada,1\n"],
    [["-l", "-H"], "1", false, true, "Ada", "a,b,c\n1,Ada,1\n"],
    [["-l"], "name", false, false, "Ada", "line_numbers,name,n\n1,Ada,1\n"],
    [["-l"], "line_numbers", false, false, "2", "line_numbers,name,n\n2,Bob,2\n"],
    [["-l"], "1-2", false, false, "Ada", "line_numbers,name,n\n"],
    [["-l", "-H"], "b", false, true, "Ada", "a,b,c\n1,Ada,1\n"]
  ] as const) {
    const input = (headerless ? "" : "name,n\n") + "Ada,1\nBob,2\n";
    for (const file of [false, true]) {
      const cli = await fixture([...flags, "-c", columns, "-m", match, ...(file ? ["data"] : [])], input,
        { "/vfs/data": input });
      const sdk = await fixture([], input, { "/vfs/data": input });
      assert.equal((await csvgrep(cli.context)).exitCode, 0);
      assert.equal((await csvgrep(sdk.context, {
        columns, zero, headerless, match, lineNumbers: true, ...(file ? { filePath: "data" } : {})
      })).exitCode, 0);
      assert.equal(cli.text(), expected, JSON.stringify({ flags, columns, file }));
      assert.deepEqual(cli.out, sdk.out);
      assert.deepEqual(cli.err, sdk.err);
    }
  }
});
test("exhausted diagnostic budgets return failure without exceeding quotas", async () => {
  for (const limits of [{ outputBytes: 2 }, { work: 0 }, { retainedBytes: 0 }]) {
    const f = await fixture(["-c", "x", "-m", "a"], "x\na\n");
    const result = await createCsvgrepCommand({ limits }).execute(f.context);
    assert.equal(result.exitCode, 1);
    assert.equal(f.error(), "");
    assert.equal(f.text(), "outputBytes" in limits ? "x\n" : "");
    assert.equal(result.accounting.retainedBytes, 0);
    if (limits.outputBytes !== undefined)
      assert.ok(result.accounting.outputBytes <= limits.outputBytes);
    await Promise.all(f.cleanups.map((cleanup) => cleanup()));
    assert.equal(f.closed(), "outputBytes" in limits ? 1 : 0);
  }
});
test("independent quota cells retire inputs and permit a fresh invocation", async () => {
  for (const limits of [
    { inputBytes: 1 }, { decodedBytes: 1 }, { fieldBytes: 1 }, { cells: 0 },
    { scannedCells: 0 }, { patternBytes: 0 }, { argumentBytes: 0 },
    { setEntries: 0 }, { setBytes: 0 }
  ]) {
    const f = await fixture(["-cx", "patternBytes" in limits ? "-ra" : "-fF"], "x\na\n", { "/vfs/F": "a\n" });
    const result = await csvgrep(f.context, undefined, { limits });
    assert.equal(result.exitCode, 1, JSON.stringify(limits));
    assert.equal(result.accounting.retainedBytes, 0);
    assert.doesNotMatch(f.text(), /a\n/);
    await Promise.all(f.cleanups.map((cleanup) => cleanup()));
  }
  const fresh = await fixture(["-cx", "-ma"], "x\na\n");
  assert.equal((await csvgrep(fresh.context)).exitCode, 0);
  assert.equal(fresh.text(), "x\na\n");
});
test("blocked output cancellation closes the producer and idempotent cleanup", async () => {
  const f = await fixture(["-cx", "-ma"], "x\na\n");
  let writes = 0;
  let entered!: () => void;
  const writing = new Promise<void>((resolve) => { entered = resolve; });
  const run = csvgrep({ ...f.context, stdout: {
    async write() {
      writes++;
      entered();
      await new Promise<void>((_resolve, reject) => {
        f.controller.signal.addEventListener("abort", () => reject(f.controller.signal.reason), { once: true });
      });
    }
  } });
  await writing;
  f.controller.abort(false);
  await assert.rejects(run, (error) => error === false);
  await Promise.all(f.cleanups.flatMap((cleanup) => [cleanup(), cleanup()]));
  assert.equal(writes, 1);
  assert.equal(f.closed(), 1);
  assert.equal(f.error(), "");
});
test("cancellation during an unfinished CSV field and match-file line retires each source", async () => {
  for (const fileMode of [false, true]) {
    const f = await fixture(["-cx", fileMode ? "-fF" : "-ma"], "x\na\n");
    let retired = 0;
    const input = (async function* () {
      try {
        yield encoder.encode(fileMode ? "a" : 'x\n"unfinished');
        f.controller.abort("parse canceled");
        yield encoder.encode("never consumed");
      } finally { retired++; }
    })();
    const fs = await nativeSource(["/vfs/F"], () => input);
    await assert.rejects(csvgrep({ ...f.context, ...(fileMode ? { fs } : { stdin: input }) }),
      (error) => error === "parse canceled");
    assert.equal(retired, 1);
    assert.equal(f.text(), fileMode ? "" : "x\n");
    assert.equal(f.closed(), fileMode ? 1 : 0);
    await Promise.all(f.cleanups.map((cleanup) => cleanup()));
  }
});
test("invalid and truncated UTF-8 match files fail after CSV header admission", async () => {
  for (const bytes of [Uint8Array.of(255), Uint8Array.of(0xc3)]) {
    const f = await fixture(["-cx", "-fF"], "x\na\n");
    let retired = 0;
    const fs = await nativeSource(["/vfs/F"], () => (async function* () {
      try { yield bytes; } finally { retired++; }
    })());
    const result = await csvgrep({ ...f.context, fs });
    assert.equal(result.exitCode, 1);
    assert.equal(f.text(), "");
    assert.match(f.error(), /error: (Invalid|Truncated) UTF-8 match file\n/);
    assert.equal(f.closed(), 1);
    assert.equal(retired, 1);
  }
});
test("Unicode inline flags have equivalent CLI and SDK bytes and status", async () => {
  const input = "x,id\n١,1\na,2\n1,3\n";
  for (const [regex, expected, status] of [
    ["(?u)\\d", "x,id\n١,1\n1,3\n", 0],
    ["(?au)\\d", "", 1]
  ] as const) {
    const cli = await fixture(["-cx", `-r${regex}`], input), sdk = await fixture([], input);
    assert.equal((await csvgrep(cli.context)).exitCode, status);
    assert.equal((await csvgrep(sdk.context, { columns: "x", regex })).exitCode, status);
    assert.equal(cli.text(), expected);
    assert.deepEqual(cli.out, sdk.out);
    assert.deepEqual(cli.err, sdk.err);
  }
});
test("independent aggregate controls and CLI/SDK parity", async () => {
  for (const [flags, any, invert, expected] of [
    [[], false, false, "a,a,1\n"],
    [["-a"], true, false, "a,a,1\na,b,2\nb,a,3\n"],
    [["-i"], false, true, "a,b,2\nb,a,3\nb,b,4\n"],
    [["-a", "-i"], true, true, "b,b,4\n"]
  ] as const) {
    const cli = await fixture(["-c", "x,y", "-m", "a", ...flags], base),
      sdk = await fixture([], base);
    assert.equal((await createCsvgrepCommand().execute(cli.context)).exitCode, 0);
    assert.equal(
      (await csvgrep(sdk.context, { columns: "x,y", match: "a", any, invert })).exitCode,
      0
    );
    assert.equal(cli.text(), "x,y,id\n" + expected);
    assert.deepEqual(cli.out, sdk.out);
    await Promise.all(cli.cleanups.map((c) => c()));
    assert.equal(cli.closed(), 1);
  }
});
test("match-file Unicode rstrip exactness, missing losing file fails admission", async () => {
  const f = await fixture(["-c", "x", "-f", "F"], "x,id\na,1\na ,2\na\t,3\n,4\n", {
    "/vfs/F": "a \na\t\n\u00a0\n"
  });
  assert.equal((await createCsvgrepCommand().execute(f.context)).exitCode, 0);
  assert.equal(f.text(), "x,id\na,1\n,4\n");
  const losing = await fixture(["-c", "x", "-r", "b", "-f", "missing"], base);
  assert.equal((await createCsvgrepCommand().execute(losing.context)).exitCode, 2);
  assert.equal(losing.text(), "");
  assert.match(losing.error(), /\[Errno 2\] No such file or directory/);
  assert.equal(losing.reads(), 0);
});
test("an explicitly supplied empty match-file path cannot fall through to substring mode", async () => {
  for (const sdk of [false, true]) {
    const f = await fixture(["-c", "x", "-f", "", "-m", "a"], base);
    const fs = f.context.fs;
    const result = await csvgrep(
      { ...f.context, fs },
      sdk ? { columns: "x", file: "", match: "a" } : undefined
    );
    assert.equal(result.exitCode, 2);
    assert.equal(f.text(), "");
    assert.match(f.error(), /\[Errno 2\] No such file or directory/);
    assert.equal(f.closed(), 0);
  }
});
test("short rows stay short; physical numbering precedes filtering", async () => {
  const f = await fixture(["-c", "y", "-r", "^$"], "x,y\na\na,b\n");
  await createCsvgrepCommand().execute(f.context);
  assert.equal(f.text(), "x,y\na\n");
  const numbered = await fixture(["-c", "x", "-m", "a", "-l"], 'x,id\n"a\nb",1\nc,2\na,3\n');
  await createCsvgrepCommand().execute(numbered.context);
  assert.equal(numbered.text(), 'line_numbers,x,id\n2,"a\nb",1\n4,a,3\n');
});
test("no matches is success with header; errors have explicit statuses before output", async () => {
  const none = await fixture(["-c", "x", "-m", "z"], base);
  assert.equal((await createCsvgrepCommand().execute(none.context)).exitCode, 0);
  assert.equal(none.text(), "x,y,id\n");
  for (const args of [[], ["-c", "x"], ["-c"], ["--wat"], ["-c", "x", "-m", "a", "one", "two"]]) {
    const f = await fixture(args, base);
    assert.equal((await createCsvgrepCommand().execute(f.context)).exitCode, 2);
    assert.equal(f.text(), "");
  }
  const invalid = await fixture(["-c", "x", "-r", "("], base);
  assert.equal((await createCsvgrepCommand().execute(invalid.context)).exitCode, 1);
  assert.equal(invalid.text(), "");
  assert.equal(invalid.error(), "error: missing ), unterminated subpattern at position 0\n");
});
test("every byte split and reused producer buffer has identical output", async () => {
  const input = encoder.encode('\ufeffx,y\r\n"é\nq",a\r\n');
  for (let split = 0; split <= input.length; split++) {
    const f = await fixture(["-c", "x", "-m", "é"], "");
    const context = {
      ...f.context,
      stdin: (async function* () {
        yield input.subarray(0, split);
        yield new Uint8Array();
        yield input.subarray(split);
      })()
    };
    await createCsvgrepCommand().execute(context);
    assert.equal(f.text(), 'x,y\n"é\nq",a\n');
  }
  const f = await fixture(["-c", "x", "-m", "a"], "");
  const buffer = encoder.encode("x\na\n");
  await createCsvgrepCommand().execute({
    ...f.context,
    stdin: (async function* () {
      yield buffer;
      buffer.fill(0);
    })()
  });
  assert.equal(f.text(), "x\na\n");
});
test("cancellation closes input and forbids post-abort writes; limits are invocation local", async () => {
  const f = await fixture(["-c", "x", "-m", "a"], base);
  f.controller.abort("stop");
  await assert.rejects(createCsvgrepCommand().execute(f.context), (e) => e === "stop");
  assert.equal(f.text(), "");
  const during = await fixture(["-c", "x", "-m", "a"], base);
  let closed = 0;
  const source = (async function* () {
    try {
      yield encoder.encode("x\n");
      during.controller.abort("stop");
      yield encoder.encode("a\n");
    } finally {
      closed++;
    }
  })();
  await assert.rejects(
    createCsvgrepCommand().execute({ ...during.context, stdin: source }),
    (e) => e === "stop"
  );
  assert.equal(closed, 1);
  assert.equal(during.text(), "x\n");
  const cmd = createCsvgrepCommand({ limits: { scannedCells: 1 } }),
    limited = await fixture(["-c", "x", "-m", "a"], base);
  assert.equal((await cmd.execute(limited.context)).exitCode, 1);
  const again = await fixture(["-c", "x", "-m", "a"], "x\na\n");
  assert.equal((await cmd.execute(again.context)).exitCode, 0);
});
test("names shortcut emits only names and closes input, tabs override delimiter, skip physical lines", async () => {
  const names = await fixture(["-n"], base);
  assert.equal((await createCsvgrepCommand().execute(names.context)).exitCode, 0);
  assert.equal(names.text(), "  1: x\n  2: y\n  3: id\n");
  const tabs = await fixture(["-c", "x", "-m", "a", "-d", ";", "-t"], "x\ty\na\tb\n");
  await createCsvgrepCommand().execute(tabs.context);
  assert.equal(tabs.text(), "x,y\na,b\n");
  const skip = await fixture(["-c", "x", "-m", "a", "-K", "1"], "ignored\r\nx,y\r\na,b\r\n");
  await createCsvgrepCommand().execute(skip.context);
  assert.equal(skip.text(), "x,y\na,b\n");
});
test("match-file split CRLF, set retention budgets and concurrent isolation", async () => {
  const input = "x,id\na,1\n,2\na ,3\n",
    file = encoder.encode("a \r\n\u00a0\r\na");
  for (let split = 0; split <= file.length; split++) {
    const f = await fixture(["-c", "x", "-f", "F"], input);
    const fs = await nativeSource(['/vfs/F'], () => (async function* () {
      yield file.subarray(0, split);
      yield file.subarray(split);
    })());
    await createCsvgrepCommand().execute({ ...f.context, fs });
    assert.equal(f.text(), "x,id\na,1\n,2\n");
  }
  const command = createCsvgrepCommand({ limits: { setEntries: 1 } }),
    bad = await fixture(["-c", "x", "-f", "F"], input, { "/vfs/F": "a\nb\n" }),
    good = await fixture(["-c", "x", "-f", "F"], input, { "/vfs/F": "a\n" });
  const results = await Promise.all([command.execute(bad.context), command.execute(good.context)]);
  assert.deepEqual(
    results.map((r) => r.exitCode),
    [1, 0]
  );
  assert.equal(bad.text(), "");
  assert.equal(good.text(), "x,id\na,1\n");
});
test("cleanup admission, blocked cooperative read, sink failure and falsey throw are preserved", async () => {
  const f = await fixture(["-c", "x", "-m", "a"], "");
  let closeCount = 0,
    readSignal: AbortSignal | undefined;
  const fs = await nativeSource(['/vfs/data'], (_path, options) => {
      assert.ok(f.cleanups.length);
      readSignal = options.signal;
      return {
        [Symbol.asyncIterator]() {
          return {
            next() {
              return new Promise<IteratorResult<Uint8Array>>((_resolve, reject) =>
                options.signal.addEventListener("abort", () => reject(options.signal.reason), {
                  once: true
                })
              );
            },
            async return() {
              closeCount++;
              return { done: true as const, value: undefined };
            }
          };
        }
      };
    });
  const run = createCsvgrepCommand().execute({
    ...f.context,
    args: ["-c", "x", "-m", "a", "data"],
    fs
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok(readSignal);
  f.controller.abort("cancel");
  await assert.rejects(run, (e) => e === "cancel");
  assert.equal(closeCount, 1);
  await Promise.all(f.cleanups.map((c) => c()));
  const falsey = await fixture(["-c", "x", "-m", "a"], base);
  await assert.rejects(
    createCsvgrepCommand().execute({
      ...falsey.context,
      stdout: {
        async write() {
          throw 0;
        }
      }
    }),
    (e) => e === 0
  );
  assert.equal(falsey.closed(), 1);
});
test("names ignores line numbers, stops at the header and closes its producer once", async () => {
  for (const sdk of [false, true]) for (const zero of [false, true]) for (const lineNumbers of [false, true]) {
    const f = await fixture(["-n", ...(zero ? ["--zero"] : []), ...(lineNumbers ? ["-l"] : [])], "");
    let pulls = 0, returns = 0;
    const stdin = {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            pulls++;
            assert.equal(pulls, 1, "names must not pull data after the header");
            // Invalid data in the same chunk must not be decoded or parsed.
            return { done: false as const, value: Uint8Array.of(...encoder.encode("x,y\n"), 255) };
          },
          async return() {
            returns++;
            return { done: true as const, value: undefined };
          }
        };
      }
    };
    const result = await csvgrep({ ...f.context, stdin }, sdk ? { names: true, zero, lineNumbers } : undefined,
      { limits: { cells: 2, outputBytes: 14 } });
    assert.equal(result.exitCode, 0, f.error());
    assert.equal(f.text(), zero ? "  0: x\n  1: y\n" : "  1: x\n  2: y\n");
    assert.equal(f.error(), "");
    assert.equal(result.accounting.inputBytes, 4);
    assert.equal(result.accounting.outputBytes, 14);
    assert.equal(result.accounting.cells, 2);
    assert.equal(result.accounting.retainedBytes, 0);
    await Promise.all(f.cleanups.flatMap(cleanup => [cleanup(), cleanup()]));
    assert.equal(pulls, 1);
    assert.equal(returns, 1);
  }
});
test("names retains output and work quotas with line numbers enabled", async () => {
  for (const limits of [{ outputBytes: 13 }, { work: 0 }]) {
    const f = await fixture(["-n", "-l"], "x,y\n");
    const result = await csvgrep(f.context, undefined, { limits });
    assert.equal(result.exitCode, 1);
    assert.equal(f.error(), "");
    if (limits.outputBytes !== undefined) {
      assert.equal(f.text(), "  1: x\n");
      assert.ok(result.accounting.outputBytes <= limits.outputBytes);
      assert.equal(f.closed(), 1);
    } else {
      assert.equal(f.text(), "");
      assert.equal(result.accounting.work, 0);
    }
  }
});
test("input cleanup failure retains the original falsey execution error", async () => {
  const f = await fixture(["-c", "x", "-m", "a"], "");
  const stdin = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          return { done: false as const, value: encoder.encode("x\n") };
        },
        async return(): Promise<IteratorResult<Uint8Array>> {
          throw false;
        }
      };
    }
  };
  await assert.rejects(
    createCsvgrepCommand().execute({
      ...f.context,
      stdin,
      stdout: {
        async write() {
          throw 0;
        }
      }
    }),
    (error) =>
      error instanceof AggregateError && error.errors.includes(0) && error.errors.includes(false)
  );
});
test("long equals options and missing values follow argument controls", async () => {
  const f = await fixture(["--columns=x", "--match=a"], base);
  assert.equal((await createCsvgrepCommand().execute(f.context)).exitCode, 0);
  assert.equal(f.text(), "x,y,id\na,a,1\na,b,2\n");
  const missing = await fixture(["-c", "x", "-m", "-a"], base);
  assert.equal((await createCsvgrepCommand().execute(missing.context)).exitCode, 2);
  assert.equal(missing.text(), "");
  const negative = await fixture(["--columns=x", "--match=-a"], "x\n-a\na\n");
  assert.equal((await createCsvgrepCommand().execute(negative.context)).exitCode, 0);
  assert.equal(negative.text(), "x\n-a\n");
});
test("independent empty-mode controls preserve headers and precedence", async () => {
  for (const [flags, expected] of [
    [["-m", ""], base],
    [["-m", "", "-a"], "x,y,id\n"],
    [["-m", "", "-i"], "x,y,id\n"],
    [["-m", "", "-a", "-i"], base],
    [["-r", ""], base],
    [["-r", "", "-a"], "x,y,id\n"],
    [["-r", "", "-m", "a"], "x,y,id\na,a,1\na,b,2\n"],
    [["-r", "", "-f", "F", "-m", "a"], "x,y,id\nb,a,3\nb,b,4\n"],
    [["-f", "empty"], "x,y,id\n"]
  ] as const) {
    const f = await fixture(["-c", "x", ...flags], base, { "/vfs/F": "b\n", "/vfs/empty": "" });
    assert.equal((await createCsvgrepCommand().execute(f.context)).exitCode, 0);
    assert.equal(f.text(), expected);
  }
});
test("versioned profile rejects unqualified codecs and quoting modes before output", async () => {
  for (const flags of [
    ["-e", "unknown-codec"],
    ["-u", "2"]
  ]) {
    const f = await fixture(["-c", "x", "-m", "a", ...flags], base);
    assert.equal((await createCsvgrepCommand().execute(f.context)).exitCode, 1);
    assert.equal(f.text(), "");
  }
});
test("producer constructor and species callbacks are never used to slice input", async () => {
  const f = await fixture(["-c", "x", "-m", "a"], "");
  const bytes = encoder.encode("x\na\n");
  Object.defineProperty(bytes, "constructor", {
    get() {
      throw new Error("Producer constructor accessed");
    }
  });
  await createCsvgrepCommand().execute({
    ...f.context,
    stdin: (async function* () {
      yield bytes;
    })()
  });
  assert.equal(f.text(), "x\na\n");
});
test("prototype-looking VFS basenames are literal operands, never inherited flag keys", async () => {
  for (const path of ["constructor", "toString", "__proto__"]) {
    const f = await fixture(["-c", "x", "-m", "a", path], "", { [`/vfs/${path}`]: "x\na\n" });
    assert.equal((await createCsvgrepCommand().execute(f.context)).exitCode, 0);
    assert.equal(f.reads(), 1);
    assert.equal(f.text(), "x\na\n");
  }
});
test("SDK dialect strings consume the same argument budget as CLI values", async () => {
  const f = await fixture([], "x\na\n");
  const result = await csvgrep(
    f.context,
    { columns: "x", match: "a", dialect: { delimiter: ",", quote: '"', escape: "\\" } },
    { limits: { argumentBytes: 4 } }
  );
  assert.equal(result.exitCode, 1);
  assert.equal(f.text(), "");
  assert.equal(f.error(), "error: argumentBytes limit exceeded\n");
});
test("dialect boolean options reject attached values", async () => {
  for (const option of ["--tabs=false", "--no-doublequote=false", "--skipinitialspace=false"]) {
    const f = await fixture(["-c", "x", "-m", "a", option], "x\na\n");
    assert.equal((await createCsvgrepCommand().execute(f.context)).exitCode, 2);
    assert.equal(f.text(), "");
    assert.equal(
      f.error(),
      `error: ${option.slice(0, option.indexOf("="))} does not accept a value\n`
    );
  }
});
test("headerless names after z repeat letters; multiline headers retain physical numbering", async () => {
  const row = Array.from({ length: 28 }, (_, i) => String(i)).join(",");
  const f = await fixture(["-H", "-c", "bb,aa", "-m", "2"], `${row}\n`);
  assert.equal((await createCsvgrepCommand().execute(f.context)).exitCode, 0);
  assert.equal(
    f.text(),
    "abcdefghijklmnopqrstuvwxyz".split("").concat("aa", "bb").join(",") + `\n${row}\n`
  );
  const multiline = await fixture(["-c", "id", "-m", "a", "-l"], '"x\ny",id\nv,a\n');
  assert.equal((await createCsvgrepCommand().execute(multiline.context)).exitCode, 0);
  assert.equal(multiline.text(), '1,"x\ny",id\n2,v,a\n');
});
test("skip-lines uses integer argument grammar rather than JavaScript number syntax", async () => {
  for (const value of ["0x1", "0b1", "1e0", "1.0", " ", "1__0", "_1", "1_", "-", "-0x1", "-1_", "١__٠", "²", "①"]) {
    const f = await fixture(["-c", "x", "-m", "a", `--skip-lines=${value}`], "ignored\nx\na\n");
    assert.equal((await createCsvgrepCommand().execute(f.context)).exitCode, 2, value);
    assert.equal(f.text(), "", value);
    assert.equal(f.error(), "error: Invalid skip-lines value\n", value);
    assert.equal(f.closed(), 0, "invalid arguments must not acquire stdin");
  }
  for (const value of ["1", "+1", "+01", "\u00a01\t", "0_1", "١", "+١", "０_١", "𝟙"]) {
    const f = await fixture(["-c", "x", "-m", "a", `--skip-lines=${value}`], "ignored\nx\na\n");
    assert.equal((await createCsvgrepCommand().execute(f.context)).exitCode, 0, value);
    assert.equal(f.text(), "x\na\n", value);
  }
});
test("skip-lines accepts Python negative integers and normalizes them to zero", async () => {
  for (const value of ["-1", "-0", "-٠", "-١", "-𝟙", "-1_0", "\u00a0-١\t"]) {
    for (const args of [[`-K${value}`], ["-K", value], [`--skip-lines=${value}`]]) {
      const f = await fixture(["-cx", "-ma", ...args], "x\na\n");
      assert.equal((await csvgrep(f.context)).exitCode, 0, JSON.stringify(args));
      assert.equal(f.text(), "x\na\n", value);
      assert.equal(f.error(), "", value);
      assert.equal(parseCsvgrepArguments(args, new CsvBudget({}, f.controller.signal)).dialect?.skipLines, 0);
    }
  }
});
test("skip-lines consumes and charges skipped bytes without retaining skipped fields", async () => {
  const input = "discard\n".repeat(10) + "x\na\n";
  for (const value of ["1_0", "١_٠", "𝟙_𝟘"]) {
    const f = await fixture(["-cx", "-ma", `-K${value}`], input);
    const result = await csvgrep(f.context, undefined, { limits: { fieldBytes: 4 } });
    assert.equal(result.exitCode, 0, f.error());
    assert.equal(f.text(), "x\na\n");
    assert.equal(result.accounting.inputBytes, encoder.encode(input).length);
    assert.ok(result.accounting.work >= input.length);
  }
  for (const limits of [{ inputBytes: input.length - 1 }, { work: 50 }, { fieldBytes: 1 }]) {
    const f = await fixture(["-cx", "-ma", "-K1_0"], input);
    assert.equal((await csvgrep(f.context, undefined, { limits })).exitCode, 1);
  }
});
test("skip-lines yields and uses bounded memory even when the count exceeds the input", async () => {
  const f = await fixture(["-cx", "-ma", `-K${Number.MAX_SAFE_INTEGER}`], "discard\n".repeat(2500));
  let ticks = 0;
  const timer = setInterval(() => ticks++, 0);
  try {
    const result = await csvgrep(f.context, undefined, { limits: { retainedBytes: 100_000 } });
    assert.equal(result.exitCode, 0, f.error());
    assert.equal(result.accounting.inputBytes, 20_000);
    assert.ok(ticks > 0);
  } finally { clearInterval(timer); }
});
test("skip-lines decimal conversion preserves integers at the safe-number boundary", () => {
  for (const [source, expected] of [
    ["9007199254740989", 9007199254740989],
    ["9007199254740991", Number.MAX_SAFE_INTEGER],
    ["٩٠٠٧١٩٩٢٥٤٧٤٠٩٩١", Number.MAX_SAFE_INTEGER],
    ["-9007199254740991", 0]
  ] as const) {
    const budget = new CsvBudget({}, new AbortController().signal);
    assert.equal(parseCsvgrepArguments([`--skip-lines=${source}`], budget).dialect?.skipLines, expected);
  }
  for (const value of ["9007199254740992", "-9007199254740992", "٩٠٠٧١٩٩٢٥٤٧٤٠٩٩٢"]) assert.throws(() => parseCsvgrepArguments(
    [`--skip-lines=${value}`], new CsvBudget({}, new AbortController().signal)
  ), { code: "ARGUMENT" });
});

// Recorded Python int(string) decimal cases; no native reference process runs in tests.
test("maxfieldsize rejects nondecimal syntax before acquiring input", async () => {
  for (const value of ["0x10", "0b10", "0o10", "1e2", "1.0", "1.5", "", " ",
    "+", "-", "1__0", "_10", "10_", "+_10", "1 0", "²", "①", "−10", "\ufeff10", "\x1c10",
    "9007199254740992", "-9007199254740992"]) {
    const f = await fixture(["-cx", "-ma", `--maxfieldsize=${value}`], "x\na\n");
    assert.equal((await createCsvgrepCommand().execute(f.context)).exitCode, 2, JSON.stringify(value));
    assert.equal(f.text(), "", value);
    assert.equal(f.error(), "error: Invalid field size\n", value);
    assert.equal(f.closed(), 0, "invalid arguments must not acquire stdin");
  }
});
test("maxfieldsize accepts Python signs, underscores, decimal digits and integer whitespace", async () => {
  for (const value of ["10", "+0010", "1_0", "+１_٠", "𝟙𝟘", "𞥑𞥐", "\u00a0\u0085+10\u3000\t",
    "\u168010\u2007\u2028\u2029\u202f\u205f"]) {
    const b = new CsvBudget({}, new AbortController().signal);
    assert.equal(parseCsvgrepArguments([`--maxfieldsize=${value}`], b).dialect?.fieldCharacters, 10, value);
    const f = await fixture(["-cx", "-ma", "-z", value], "x\na\n");
    assert.equal((await createCsvgrepCommand().execute(f.context)).exitCode, 0, value);
    assert.equal(f.text(), "x\na\n", value);
  }
  for (const value of ["0", "+0", "-0", "-1", "9007199254740989", "9007199254740991", "-9007199254740991"]) {
    const b = new CsvBudget({}, new AbortController().signal);
    assert.equal(parseCsvgrepArguments(["-z", value], b).dialect?.fieldCharacters, Number(value));
  }
});
test("maxfieldsize CLI and SDK enforce identical character and byte caps", async () => {
  for (const [value, fieldCharacters, input, fieldBytes, status] of [
    ["+0_2", 2, "x\n😀😀\n", 8, 0],
    ["２", 2, "x\n😀😀😀\n", 100, 1],
    ["1_0", 10, "x\n😀😀\n", 4, 1],
    ["-0", -0, "x\na\n", 100, 1],
    ["-1", -1, "x\na\n", 100, 2]
  ] as const) {
    const cli = await fixture(["-cx", "-m", "", `--maxfieldsize=${value}`], input);
    const sdk = await fixture([], input);
    const configuration = { limits: { fieldBytes } };
    assert.equal((await createCsvgrepCommand(configuration).execute(cli.context)).exitCode, status);
    assert.equal((await csvgrep(sdk.context, { columns: "x", match: "", dialect: { fieldCharacters } }, configuration)).exitCode, status);
    assert.equal(cli.text(), sdk.text());
    assert.equal(cli.error(), sdk.error());
  }
});
test("maxfieldsize parsing is bounded by argument admission and charged work", async () => {
  const value = "0".repeat(4096) + "1";
  const f = await fixture(["-cx", "-ma", "--maxfieldsize", value], "x\na\n");
  const result = await createCsvgrepCommand({ limits: { argumentBytes: 64 } }).execute(f.context);
  assert.equal(result.exitCode, 1);
  assert.match(f.error(), /argumentBytes limit/);
  assert.equal(f.closed(), 0);
  const budget = new CsvBudget({ work: 100 }, new AbortController().signal);
  assert.throws(() => parseCsvgrepArguments(["-z", value], budget), { code: "LIMIT" });
  for (const digit of ["0", "𝟘"]) {
    const work: number[] = [];
    for (const length of [64, 128]) {
      const b = new CsvBudget({}, new AbortController().signal);
      assert.equal(parseCsvgrepArguments(["-z", digit.repeat(length) + "1"], b).dialect?.fieldCharacters, 1);
      work.push(b.accounting.work);
    }
    assert.ok(work[0]! >= 65);
    assert.ok(work[1]! <= work[0]! * 2, "conversion work must grow linearly");
  }
});

test("grouped flags and attached values preserve CLI/SDK parity and literal operands", async () => {
  for (const args of [
    ["-ai", "-cx,y", "-ma"],
    ["-aicx,y", "-ma"],
    ["-c", "x,y", "-aim", "a"]
  ]) {
    const cli = await fixture(args, base), sdk = await fixture([], base);
    assert.equal((await createCsvgrepCommand().execute(cli.context)).exitCode, 0);
    assert.equal((await csvgrep(sdk.context, { columns: "x,y", match: "a", any: true, invert: true })).exitCode, 0);
    assert.equal(cli.text(), "x,y,id\nb,b,4\n");
    assert.deepEqual(cli.out, sdk.out);
    assert.equal(cli.error(), "");
  }
  assert.equal(parseCsvgrepArguments(["-c=x"], new CsvBudget({}, new AbortController().signal)).columns, "=x");
  const literal = await fixture(["-cx", "-m-a", "--", "-ai"], "", { "/vfs/-ai": "x\n-a\nb\n" });
  assert.equal((await createCsvgrepCommand().execute(literal.context)).exitCode, 0);
  assert.equal(literal.text(), "x\n-a\n");
  const dialect = await fixture(["-tcx", "-ma", "-d;"], "x\ty\na\tb\n");
  assert.equal((await createCsvgrepCommand().execute(dialect.context)).exitCode, 0);
  assert.equal(dialect.text(), "x,y\na,b\n");
  for (const args of [["-ax"], ["-aic"]]) {
    const f = await fixture(args, base);
    assert.equal((await createCsvgrepCommand().execute(f.context)).exitCode, 2);
    assert.equal(f.text(), "");
  }
});

test("csvgrep -n flushes a single-line header without trailing newline and accepts negative numeric option values", async () => {
  const eofHeader = await fixture(["-n"], "name,n");
  assert.equal((await createCsvgrepCommand().execute(eofHeader.context)).exitCode, 0, eofHeader.error());
  assert.equal(eofHeader.text(), "  1: name\n  2: n\n");

  const openStart = await fixture(["-c", "-1", "-m", "1"], "a,b\n1,-5\n2,3\n");
  assert.equal((await createCsvgrepCommand().execute(openStart.context)).exitCode, 0, openStart.error());
  assert.equal(openStart.text(), "a,b\n1,-5\n");

  const negMatch = await fixture(["-c", "2", "-m", "-5"], "a,b\n1,-5\n2,3\n");
  assert.equal((await createCsvgrepCommand().execute(negMatch.context)).exitCode, 0, negMatch.error());
  assert.equal(negMatch.text(), "a,b\n1,-5\n");

  const negRegex = await fixture(["-c", "2", "-r", "-5"], "a,b\n1,-5\n2,3\n");
  assert.equal((await createCsvgrepCommand().execute(negRegex.context)).exitCode, 0, negRegex.error());
  assert.equal(negRegex.text(), "a,b\n1,-5\n");
});

test("standard regex groups, repetition, alternation and word boundaries", async () => {
  for (const regex of ["user_[0-9]+", "^(user|admin)_[0-9]{2}$", "\\b\\w+_[0-9]+\\b"]) {
    const f = await fixture(["-c", "name", "-r", regex], "name\nuser_12\nother\n");
    assert.equal((await csvgrep(f.context)).exitCode, 0, f.error());
    assert.equal(f.text(), "name\nuser_12\n");
  }
});

test("encoding, quoting and field character options work", async () => {
  for (const encoding of ["utf-8", "utf8", "ascii", "latin1"]) for (const quoting of ["1", "2"]) {
    const f = await fixture(["-c", "name", "-m", "foo", "-e", encoding, "-u", quoting, "-z", "4"], '"name"\n"foo"\n"bar"\n');
    assert.equal((await csvgrep(f.context)).exitCode, 0, f.error());
    assert.equal(f.text(), "name\nfoo\n");
  }
});

test("csvgrep yields independently of wall-clock progress", async () => {
  const f = await fixture(["-c", "1", "-m", "x"], "name\n" + "x\n".repeat(2500));
  let ticks = 0;
  const timer = setInterval(() => ticks++, 0);
  try { assert.equal((await csvgrep(f.context)).exitCode, 0); assert.ok(ticks > 0); }
  finally { clearInterval(timer); }
});

test("retaining sinks preserve every batch and matched rows before an input failure", async () => {
  const rows = Array.from({ length: 2500 }, (_, i) => `yes,${i}\n`).join("");
  for (const failed of [false, true]) {
    const f = await fixture(["-c1", "-myes"], "match,id\n" + rows);
    const chunks: Uint8Array[] = [];
    const result = await csvgrep({ ...f.context,
      stdin: (async function* () {
        yield encoder.encode("match,id\n" + rows);
        if (failed) throw new CsvError("INPUT", "read failed");
      })(),
      stdout: { async write(bytes) { chunks.push(bytes); } }
    });
    assert.equal(result.exitCode, failed ? 1 : 0);
    assert.equal(chunks.map(bytes => new TextDecoder().decode(bytes)).join(""), "match,id\n" + rows);
    if (failed) assert.ok(f.error().includes("error:"));
  }
});

test("retained fallback uses a finite window even with unlimited transfer limits", async () => {
  for (const limits of [{}, { inputBytes: Infinity, retainedBytes: Infinity }, { inputBytes: 1000 }, { retainedBytes: 1000 }]) {
    const run = await fixture(['-c1', '-mx', 'data.csv'], '');
    let reads = 0;
    const context = { ...run.context, fs: await retainedFixture(async (_path, options) => {
      reads++;
      assert.ok(options.signal instanceof AbortSignal);
      assert.ok(options.maxBytes > 0 && options.maxBytes <= 65536);
      if (limits.inputBytes === 1000 || limits.retainedBytes === 1000) assert.ok(options.maxBytes <= 1000);
      return encoder.encode('a\nx\n');
    }) };
    assert.equal((await csvgrep(context, undefined, { limits })).exitCode, 0);
    assert.equal(reads, 1);
    assert.equal(run.text(), 'a\nx\n');
    await Promise.all(run.cleanups.map(cleanup => cleanup()));
  }
});

async function retainedFixture(load: (path: string, options: { signal: AbortSignal; maxBytes: number }) => Promise<Uint8Array>): Promise<CommandContext['fs']> {
  return nativeSource(['/vfs/data.csv'], (path, options) => (async function* () { yield await load(path, options); })());
}

for (const flag of ["--help", "-h"]) test(`csvgrep ${flag} prints usage without reading input`, async () => {
 const f = await fixture([flag], "");
 const result = await createCsvgrepCommand().execute(f.context);
 assert.equal(result.exitCode, 0, f.error());
 assert.ok(f.text().includes("usage: csvgrep"));
 assert.equal(f.error(), "");
 assert.equal(f.reads(), 0);
});

// csvkit 2.2.0 cli.py: run() writes BOM_UTF8 before CSVGrep.main();
// argparse version actions print "%(prog)s 2.2.0" and exit before opening input.
test("csvgrep adds one UTF-8 BOM before CSV, names, empty input and semantic errors", async () => {
  for (const [args, input, output, status] of [
    [["-c", "x", "-m", "a"], "x,y\na,b\nz,c\n", "x,y\na,b\n", 0],
    [["-n"], "x,y\na,b\n", "  1: x\n  2: y\n", 0],
    [["-c", "x", "-m", "a"], "", "\n", 0],
    [[], "x\na\n", "", 2]
  ] as const) {
    const f = await fixture(["--add-bom", ...args], input);
    const result = await csvgrep(f.context);
    assert.equal(result.exitCode, status, f.error());
    assert.deepEqual(f.out, [...encoder.encode(`\ufeff${output}`)]);
    if (status === 0) assert.equal(f.error(), "");
    else assert.ok(f.error().includes("You must specify at least one column"));
  }
  const plain = await fixture(["-c", "x", "-m", "a"], "x,y\na,b\nz,c\n");
  assert.equal((await csvgrep(plain.context)).exitCode, 0);
  assert.deepEqual(plain.out, [...encoder.encode("x,y\na,b\n")]);
  assert.equal(plain.error(), "");
});

test("csvgrep version shortcuts do not read input or emit a BOM", async () => {
  for (const args of [["-V"], ["--version"], ["--add-bom", "-V", "/missing.csv"], ["-nV"], ["--version", "--unknown"]]) {
    const f = await fixture(args, "x\na\n");
    const result = await createCsvgrepCommand().execute(f.context);
    assert.equal(result.exitCode, 0, f.error());
    assert.deepEqual(f.out, [...encoder.encode("csvgrep 2.2.0\n")]);
    assert.equal(f.error(), "");
    assert.equal(f.reads(), 0);
    assert.equal(f.closed(), 0);
  }
});

test("csvgrep common flags reject attached values without output", async () => {
  for (const flag of ["--add-bom=yes", "--version=yes"]) {
    const f = await fixture([flag], "x\na\n");
    assert.equal((await csvgrep(f.context)).exitCode, 2);
    assert.deepEqual(f.out, []);
    assert.ok(f.error().includes("does not accept a value"));
    assert.equal(f.closed(), 0);
  }
});

test("csvgrep SDK exposes BOM and version with the same output budgets", async () => {
  const f = await fixture([], "x\na\n");
  assert.equal((await csvgrep(f.context, { columns: "x", match: "a", addBom: true })).exitCode, 0);
  assert.deepEqual(f.out, [...encoder.encode("\ufeffx\na\n")]);
  const version = await fixture([], "");
  assert.equal((await csvgrep(version.context, { version: true, addBom: true, filePath: "/missing.csv" })).exitCode, 0);
  assert.deepEqual(version.out, [...encoder.encode("csvgrep 2.2.0\n")]);
  assert.equal(version.reads(), 0);
  for (const outputBytes of [2, 3]) {
    const limited = await fixture(["--add-bom", "-c", "x", "-m", "a"], "x\na\n");
    const result = await csvgrep(limited.context, undefined, { limits: { outputBytes } });
    assert.equal(result.exitCode, 1);
    assert.deepEqual(limited.out, outputBytes === 3 ? [239, 187, 191] : []);
    assert.equal(result.accounting.outputBytes, outputBytes === 3 ? 3 : 0);
  }
  const limited = await fixture(["-V"], "");
  assert.equal((await csvgrep(limited.context, undefined, { limits: { outputBytes: 0 } })).exitCode, 1);
  assert.deepEqual(limited.out, []);
  assert.equal(limited.closed(), 0);
});

test("csvgrep help lists supported dialect and common controls", async () => {
  const f = await fixture(["--help"], "");
  assert.equal((await csvgrep(f.context)).exitCode, 0);
  for (const flag of ["--delimiter", "--tabs", "--quotechar", "--quoting", "--no-doublequote", "--escapechar", "--encoding", "--skipinitialspace", "--maxfieldsize", "--skip-lines", "--no-header-row", "--linenumbers", "--zero", "--add-bom", "--version"]) {
    assert.ok(f.text().includes(flag), `help is missing ${flag}`);
  }
});
test("ignore-case numeric and mixed-case ranges filter with CLI/SDK parity", async () => {
  for (const [regex, input, expected] of [
    ["(?i)[0-9]", "x\n7\n/\n:\na\n", "x\n7\n"],
    ["(?i)[A-z]", "x\n_\n@\n{\na\nK\n", "x\n_\na\nK\n"]
  ] as const) for (const sdk of [false, true]) {
    const f = await fixture(["-cx", `-r${regex}`], input);
    const result = await csvgrep(f.context, sdk ? { columns: "x", regex } : undefined);
    assert.equal(result.exitCode, 0, f.error());
    assert.equal(f.text(), expected);
    assert.equal(f.error(), "");
    assert.equal(result.accounting.retainedBytes, 0);
    assert.equal(f.reads(), 0);
    assert.equal(f.closed(), 1);
  }
});


test("Python Unicode and captures filter through CLI and SDK without filesystem effects", async () => {
  const regex = "(?x) ^ (?P<word>(?i:é[a-z]+)\\w) - (?P=word) $";
  for (const sdk of [false, true]) {
    const f = await fixture(["-c", "value", "-r", regex], "value\nÉAbé-ÉAbé\nÉAbé-ÉAbx\n");
    const result = sdk ? await csvgrep(f.context, { columns: "value", regex }) : await createCsvgrepCommand().execute(f.context);
    assert.equal(result.exitCode, 0, f.error());
    assert.equal(f.text(), "value\nÉAbé-ÉAbé\n");
    assert.equal(f.error(), "");
    assert.equal(result.accounting.retainedBytes, 0);
    assert.equal(f.reads(), 0);
    assert.equal(f.closed(), 1);
  }
});

// Recorded csvkit 2.2.0 behavior: this conflict is a runtime header error.
test("names rejects headerless input before reading and after the optional BOM", async () => {
  const diagnostic = "RequiredHeaderError: You cannot use --no-header-row with the -n or --names options.\n";
  for (const [args, options] of [
    [["-n", "-H"], undefined],
    [["--names", "--no-header-row"], undefined],
    [["-nHl"], undefined],
    [["--names", "--no-header-row", "--linenumbers", "--add-bom"], undefined],
    [[], { names: true, headerless: true, addBom: false }],
    [[], { names: true, headerless: true, lineNumbers: true, addBom: true }]
  ] as const) {
    const f = await fixture(args, "name,city\nAda,York\n");
    const writes: string[] = [];
    const result = await csvgrep({
      ...f.context,
      stdin: { [Symbol.asyncIterator]() { throw new Error("input must remain unread"); } },
      stdout: { async write(bytes) { f.out.push(...bytes); writes.push("stdout"); } },
      stderr: { async write(bytes) { f.err.push(...bytes); writes.push("stderr"); } }
    }, options);
    const addBom = args.some(arg => arg === "--add-bom") || options?.addBom;
    assert.equal(result.exitCode, 1);
    assert.equal(f.error(), diagnostic);
    assert.deepEqual(f.out, addBom ? [239, 187, 191] : []);
    assert.deepEqual(writes, addBom ? ["stdout", "stderr"] : ["stderr"]);
    assert.equal(f.reads(), 0);
    assert.equal(result.accounting.inputBytes, 0);
    assert.equal(result.accounting.outputBytes, encoder.encode(diagnostic).length + (addBom ? 3 : 0));
    assert.equal(result.accounting.retainedBytes, 0);
  }
});
