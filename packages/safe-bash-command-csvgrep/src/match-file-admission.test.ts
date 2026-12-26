import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { FsError } from "safe-bash-contracts/errors";
import { csvgrep, type CsvgrepOptions } from "./index.js";
import { nativeSource } from "./test-filesystem.js";

const encoder = new TextEncoder();
// Recorded csvkit 2.2.0 / CPython 3.12 argparse output.
const usage = "usage: csvgrep [-h] [-d DELIMITER] [-t] [-q QUOTECHAR] [-u {0,1,2,3,4,5}] [-b]\n" +
  "               [-p ESCAPECHAR] [-z FIELD_SIZE_LIMIT] [-e ENCODING] [-S] [-H]\n" +
  "               [-K SKIP_LINES] [-v] [-l] [--add-bom] [--zero] [-V] [-n]\n" +
  "               [-c COLUMNS] [-m PATTERN] [-r REGEX] [-f MATCHFILE] [-i] [-a]\n" +
  "               [FILE]\n";
const missingDiagnostic = usage + "csvgrep: error: argument -f/--file: can't open 'missing': [Errno 2] No such file or directory: 'missing'\n";
async function fixture(args: string[], input = "x\na\nb\n") {
  const events: string[] = [], out: number[] = [], err: number[] = [];
  const controller = new AbortController();
  const fs = await nativeSource(["/vfs/first", "/vfs/last"], path => (async function* () {
    events.push(`read ${path}`);
    yield encoder.encode(path.endsWith("first") ? "a\n" : "b\n");
  })());
  const open = fs.open.bind(fs), release = fs.release.bind(fs);
  let active = 0;
  fs.open = async (...args) => {
    const fh = await open(...args);
    active++;
    events.push("open");
    return fh;
  };
  fs.release = async (...args) => {
    active--;
    events.push("release");
    await release(...args);
  };
  const context: CommandContext = {
    command: "csvgrep", args, cwd: "/vfs", env: {}, fs, signal: controller.signal,
    stdin: (async function* () { events.push("stdin"); yield encoder.encode(input); })(),
    stdout: { async write(bytes) { out.push(...bytes); } },
    stderr: { async write(bytes) { err.push(...bytes); } }
  };
  return { context, events, controller, active: () => active,
    output: () => new TextDecoder().decode(Uint8Array.from(out)),
    error: () => new TextDecoder().decode(Uint8Array.from(err)) };
}

// csvkit 2.2.0: argparse FileType('r') acquires every -f in order. main()
// reads/selects the CSV header before compiling regex or reading match-file text.
for (const args of [
  ["-c", "1", "-f", "missing", "-f", "last"],
  ["-c", "1", "-r", "^a$", "-f", "missing"],
  ["-n", "-f", "missing"],
  ["-cx", "-ra", "-fmissing"],
  ["-cx", "-fmissing", "--file=last"],
  ["-n", "-fmissing"],
  ["-fmissing", "-r("],
  ["-fmissing", "--quoting=invalid"],
]) test(`match-file acquisition wins: ${args.join(" ")}`, async () => {
  const f = await fixture(args, "x,y\na,a\na,b\nb,a\nb,b\n");
  const result = await csvgrep(f.context);
  assert.equal(result.exitCode, 2);
  assert.equal(f.output(), "");
  assert.equal(f.error(), missingDiagnostic);
  assert.deepEqual(f.events, []);
  assert.equal(f.active(), 0);
});

test("SDK admits a losing file before regex and column validation", async () => {
  const f = await fixture([]);
  const result = await csvgrep(f.context, { columns: "missing", regex: "(", file: "missing" });
  assert.equal(result.exitCode, 2);
  assert.equal(f.error(), missingDiagnostic);
  assert.equal(f.output(), "");
  assert.deepEqual(f.events, []);
});

test("repeated files open in order but only the last file is read", async () => {
  const f = await fixture(["-cx", "-ffirst", "--file=last"]);
  assert.equal((await csvgrep(f.context)).exitCode, 0);
  assert.equal(f.output(), "x\nb\n");
  assert.equal(f.error(), "");
  assert.deepEqual(f.events, ["open", "release", "open", "stdin", "read /vfs/last", "release"]);
  assert.equal(f.active(), 0);
});

for (const options of [{ columns: "x", regex: "a", file: "first" }, { names: true, file: "first" }] satisfies CsvgrepOptions[])
  test(`unused file is opened and released without reading: ${JSON.stringify(options)}`, async () => {
    const f = await fixture([]);
    const result = await csvgrep(f.context, options, { limits: { setEntries: 0 } });
    assert.equal(result.exitCode, 0);
    assert.equal(f.output(), options.names ? "  1: x\n" : "x\na\n");
    assert.equal(f.error(), "");
    assert.deepEqual(f.events, ["open", "stdin", "release"]);
    assert.equal(f.active(), 0);
  });

for (const [input, columns, expected] of [
  ["x\na\n", "missing", "ColumnIdentifierError: Column 'missing' is invalid. It is neither an integer nor a column name. Column names are: 'x'\n"],
  ["not-a-number\n", "1", "numeric"],
] as const) test(`header/column errors precede invalid regex: ${columns}`, async () => {
  const f = await fixture([`-c${columns}`, "-r(", ...(expected === "numeric" ? ["-u2"] : [])], input);
  assert.equal((await csvgrep(f.context)).exitCode, 1);
  assert.equal(f.output(), "");
  if (expected === "numeric") assert.doesNotMatch(f.error(), /unterminated subpattern/);
  else assert.equal(f.error(), expected);
  assert.deepEqual(f.events, ["stdin"]);
});

test("invalid columns do not consume match-file content", async () => {
  const f = await fixture(["-cmissing", "-ffirst"]);
  assert.equal((await csvgrep(f.context)).exitCode, 1);
  assert.equal(f.output(), "");
  assert.equal(f.error(), "ColumnIdentifierError: Column 'missing' is invalid. It is neither an integer nor a column name. Column names are: 'x'\n");
  assert.deepEqual(f.events, ["open", "stdin", "release"]);
});

test("opened files are released on later argument failure and cancellation", async () => {
  const invalid = await fixture(["-ffirst", "--quoting=invalid"]);
  assert.equal((await csvgrep(invalid.context)).exitCode, 2);
  assert.equal(invalid.active(), 0);
  assert.deepEqual(invalid.events, ["open", "release"]);
  const canceled = await fixture(["-cx", "-ffirst"]);
  const open = canceled.context.fs.open.bind(canceled.context.fs);
  canceled.context.fs.open = async (...args) => {
    const handle = await open(...args);
    canceled.controller.abort("stop");
    return handle;
  };
  await assert.rejects(csvgrep(canceled.context), error => error === "stop");
  assert.equal(canceled.active(), 0);
  assert.equal(canceled.output(), "");
});

test("denied losing match files fail without reading CSV or escaping the VFS", async () => {
  const f = await fixture(["-cx", "-ra", "-ffirst"]);
  f.context.fs.open = async () => { throw new FsError("EACCES"); };
  assert.equal((await csvgrep(f.context)).exitCode, 2);
  assert.equal(f.error(), usage + "csvgrep: error: argument -f/--file: can't open 'first': [Errno 13] Permission denied: 'first'\n");
  assert.equal(f.output(), "");
  assert.deepEqual(f.events, []);
});

for (const [path, quoted] of [
  ["./missing", "'./missing'"],
  ["/missing", "'/missing'"],
  ["a'b", '"a\'b"'],
  ["a\n\u00a0", "'a\\n\\xa0'"],
] as const) test(`match-file diagnostics retain the quoted operand: ${JSON.stringify(path)}`, async () => {
  const f = await fixture(["-v", "-f", path]);
  assert.equal((await csvgrep(f.context)).exitCode, 2);
  assert.equal(f.error(), usage + `csvgrep: error: argument -f/--file: can't open ${quoted}: [Errno 2] No such file or directory: ${quoted}\n`);
  assert.equal(f.output(), "");
  assert.deepEqual(f.events, []);
});

test("a later missing match file releases the earlier handle before failing", async () => {
  const f = await fixture(["-ffirst", "-fmissing", "--help"]);
  assert.equal((await csvgrep(f.context)).exitCode, 2);
  assert.equal(f.error(), missingDiagnostic);
  assert.equal(f.output(), "");
  assert.deepEqual(f.events, ["open", "release"]);
  assert.equal(f.active(), 0);
});

test("match-file diagnostics respect output limits without changing admission status", async () => {
  const f = await fixture(["-fmissing"]);
  const result = await csvgrep(f.context, undefined, { limits: { outputBytes: 1 } });
  assert.equal(result.exitCode, 2);
  assert.equal(result.accounting.outputBytes, 0);
  assert.equal(f.error(), "");
  assert.equal(f.output(), "");
  assert.deepEqual(f.events, []);
});
