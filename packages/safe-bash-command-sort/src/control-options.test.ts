import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createSortCommand } from "./index.js";
import { SortRecord } from "./records.js";

async function run(args: string[], stdin = "b\na\n", files: Record<string, string | Uint8Array> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, data] of Object.entries(files)) await writeFuseFile(fs, `/${name}`, typeof data === "string" ? Buffer.from(data) : data);
  const output: Uint8Array[] = [], errors: Uint8Array[] = [];
  const context: CommandContext = {
    command: "sort", args, fs, cwd: "/", env: { LC_ALL: "C" }, signal: new AbortController().signal,
    stdin: toByteSource(stdin),
    stdout: { async write(bytes) { assert.ok(bytes.length <= 64 * 1024); output.push(bytes.slice()); } },
    stderr: { async write(bytes) { errors.push(bytes.slice()); } },
    onInternalError(error) { throw error; },
  };
  const result = await createSortCommand().execute(context);
  return { exitCode: result.exitCode, stdout: Buffer.concat(output).toString(), stderr: Buffer.concat(errors).toString(), fs };
}

// GNU coreutils 9.4/9.7 reject distinct names but accept repeated identical names.
for (const args of [
  ["-o", "x", "-o", "y"],
  ["-ox", "-oy"],
  ["--output=x", "--output=y"],
  ["-ox", "--output", "y"],
  ["-ox", "-oy", "-ox"],
  ["-ox", "--output=./x"],
]) test(`conflicting output names preserve files: ${args.join(" ")}`, async () => {
  for (const existing of [false, true]) {
    const result = await run(args, "", existing ? { x: "keep x", y: "keep y" } : {});
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "sort: multiple output files specified\n");
    for (const name of ["x", "y"]) {
      if (existing) assert.equal(Buffer.from(await readFuseFile(result.fs, `/${name}`)).toString(), `keep ${name}`);
      else await assert.rejects(readFuseFile(result.fs, `/${name}`), { code: "ENOENT" });
    }
  }
});

for (const args of [
  ["-o", "x", "-o", "x"],
  ["-ox", "-ox"],
  ["--output=x", "--output=x"],
  ["-ox", "--output", "x"],
]) test(`identical output names remain accepted: ${args.join(" ")}`, async () => {
  const result = await run(args, "b\na\n", { x: "keep" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(result.fs, "/x")).toString(), "a\nb\n");
});

// Compact outputs recorded from GNU coreutils sort 9.4 with LC_ALL=C.
for (const [args, stdin, stdout, diagnostics] of [
  [[], "b\na\n", "a\n_\nb\n_\n", ""],
  [["-k2,2n"], "b 20x\na 3x\nc xyz\n", "c xyz\n  ^ no match for key\n_____\na 3x\n  _\n____\nb 20x\n  __\n_____\n", "sort: note numbers use '.' as a decimal point in this locale\n"],
  [["-k2,2"], "b z\na x\n", "a x\n __\n___\nb z\n __\n___\n", "sort: leading blanks are significant in key 1; consider also specifying 'b'\n"],
  [["-t:", "-k2,2n", "-s"], "a:12\nb:3\n", "b:3\n  _\na:12\n  __\n", "sort: note numbers use '.' as a decimal point in this locale\n"],
  [["-k3,3"], "a b\n", "a b\n   ^ no match for key\n___\n", "sort: leading blanks are significant in key 1; consider also specifying 'b'\n"],
  [["-z"], "b\0a\0", "a\n_\nb\n_\n", ""],
  [[], "a\tb\n", "a>b\n___\n", ""],
  [["-n"], "  -12.5foo\nx\n", "  -12.5foo\n  _____\n__________\nx\n^ no match for key\n_\n", "sort: note numbers use '.' as a decimal point in this locale\n"],
] as const) test(`GNU debug annotations: ${args.join(" ")} ${JSON.stringify(stdin)}`, async () => {
  const result = await run(["--debug", ...args], stdin);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, stdout);
  assert.equal(result.stderr, "sort: text ordering performed using simple byte comparison\n" + diagnostics);
});

for (const [args, prefix, tieBreaker] of [
  [["-M"], "", true],
  [["--sort=month"], "", true],
  [["-sM"], "", false],
  [["-uM"], "", false],
  [["-rM"], "", true],
  [["-k2,2M"], "row ", true],
] as const) for (const delimiter of ["\n", "\0"]) {
  test(`month debug recognizes only valid prefixes: ${args.join(" ")} ${JSON.stringify(delimiter)}`, async () => {
    const options = [...args, ...(delimiter === "\0" ? ["-z"] : [])];
    for (const [key, annotation] of [
      ...["jan", "FEBruary", "Mar", "APR", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        .map(key => [key, "___"]),
      ...["xyz", "J", "Ja", "Jaxx", "123", ""].map(key => [key, "^ no match for key"]),
      ["  bad", "  ^ no match for key"],
      ["\tzzz", " ^ no match for key"],
      ["  jAnuary", "  ___"],
      ["\tFeB", " ___"],
    ]) {
      const record = prefix + key;
      const result = await run(["--debug", ...options], record + delimiter);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, record.replaceAll("\t", ">") + "\n"
        + " ".repeat(prefix.length) + annotation + "\n"
        + (tieBreaker ? (record.length ? "_".repeat(record.length) : "^ no match for key") + "\n" : ""), JSON.stringify(record));
      const ordinary = await run(options, record + delimiter);
      assert.equal(ordinary.exitCode, 0, ordinary.stderr);
      assert.equal(ordinary.stdout, record + delimiter);
    }
  });
}

// Recorded GNU diagnostics: character offsets can make blanks significant even
// when numeric/month parsing skips them, and endpoint b modifiers are independent.
for (const [args, warning, decimal] of [
  [["-k1.2,1.4"], false, false],
  [["-k1,1"], true, false],
  [["-k1.2,1"], true, false],
  [["-k2.2,2.4n"], true, true],
  [["-k2.2,2.4g"], true, true],
  [["-k2.2,2.4h"], true, true],
  [["-k2.2,2.4M"], true, false],
  [["-k2,2n"], false, true],
  [["-k2,2.0n"], false, true],
  [["-k2.2,2n"], true, true],
  [["-k2,2.4n"], true, true],
  [["-k2.2b,2.4n"], true, true],
  [["-k2.2n,2.4b"], true, true],
  [["-k2b,2.4n"], true, true],
  [["-k2n,2.4b"], false, true],
  [["-k2,2b"], true, false],
  [["-k2.2b,2.4nb"], false, true],
  [["-b", "-k2.2,2.4"], false, false],
  [["-bn", "-k2.2,2.4"], false, true],
  [["-t:", "-k2.2,2.4n"], false, true],
] as const) test(`GNU debug blank warnings: ${args.join(" ")}`, async () => {
  for (const delimiter of ["\n", "\0"]) {
    const result = await run(["--debug", ...args, ...(delimiter === "\0" ? ["-z"] : [])],
      ["  a: 12", " b:  3", "a: 12", ""].join(delimiter));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "sort: text ordering performed using simple byte comparison\n"
      + (warning ? "sort: leading blanks are significant in key 1; consider also specifying 'b'\n" : "")
      + (decimal ? "sort: note numbers use '.' as a decimal point in this locale\n" : ""));
  }
});

test("debug preserves zero-width, blank and decimal warning order", async () => {
  const result = await run(["--debug", "-k3,2n", "-k2.2,2.4n"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "sort: text ordering performed using simple byte comparison\n"
    + "sort: key 1 has zero width and will be ignored\n"
    + "sort: leading blanks are significant in key 2; consider also specifying 'b'\n"
    + "sort: note numbers use '.' as a decimal point in this locale\n");
});

for (const option of ["-c", "-C", "-o/output"]) test(`debug rejects ${option} before changing output`, async () => {
  const result = await run(["--debug", option], "b\na\n", { output: "keep" });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("incompatible"), result.stderr);
  assert.equal(Buffer.from(await readFuseFile(result.fs, "/output")).toString(), "keep");
});

for (const args of [["--files0-from=list"], ["--files0-from", "list", "-m"], ["--files0-from=list", "-o", "first file"]]) {
  test(`NUL file lists preserve names and output aliases: ${args.join(" ")}`, async () => {
    const files = { list: "first file\0second\nfile\0", "first file": "a\nc\n", "second\nfile": "b\nd\n" };
    const result = await run(args, "unused", files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(args.includes("-o") ? Buffer.from(await readFuseFile(result.fs, "/first file")).toString() : result.stdout, "a\nb\nc\nd\n");
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(result.fs, "/list")).toString(), files.list);
  });
}

test("file lists accept stdin, an unterminated last name, and stdin data from a named list", async () => {
  const fromStdin = await run(["--files0-from=-"], "input", { input: "b\na\n" });
  assert.equal(fromStdin.exitCode, 0, fromStdin.stderr);
  assert.equal(fromStdin.stdout, "a\nb\n");
  const dataStdin = await run(["--files0-from=list"], "b\na\n", { list: "-\0" });
  assert.equal(dataStdin.exitCode, 0, dataStdin.stderr);
  assert.equal(dataStdin.stdout, "a\nb\n");
});

for (const [args, list, message] of [
  [["--files0-from=list", "input", "-o/output"], "input\0", "extra operand"],
  [["--files0-from=list", "-o/output"], "", "no input"],
  [["--files0-from=list", "-o/output"], "\0", "invalid zero-length file name"],
  [["--files0-from=-", "-o/output"], "-\0", "no file name of '-' allowed"],
  [["--files0-from=list", "-c"], "input\0input\0", "extra operand"],
] as const) test(`invalid file list: ${message}`, async () => {
  const result = await run([...args], list, { list, input: "a\n", output: "keep" });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes(message), result.stderr);
  assert.equal(Buffer.from(await readFuseFile(result.fs, "/output")).toString(), "keep");
});

test("listed data still obeys the shared input and record limits", async () => {
  for (const option of ["--max-records=1", "--max-input-bytes=3"]) {
    const result = await run(["--files0-from=list", option, "-o/output"], "", { list: "one\0two\0", one: "a\n", two: "b\n", output: "keep" });
    assert.equal(result.exitCode, 2);
    assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
    assert.equal(Buffer.from(await readFuseFile(result.fs, "/output")).toString(), "keep");
  }
});

for (const count of ["1", "4", "1000000"]) test(`parallel=${count} preserves ordered output`, async () => {
  const result = await run([`--parallel=${count}`, "-n"], "10\n2\n1\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "1\n2\n10\n");
  assert.equal(result.stderr, "");
});
for (const count of ["0", "-1", "1.5", "junk"]) test(`parallel rejects ${count}`, async () => {
  const result = await run([`--parallel=${count}`, "-o/output"], "", { output: "keep" });
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("invalid"), result.stderr);
  assert.equal(Buffer.from(await readFuseFile(result.fs, "/output")).toString(), "keep");
});

test("random-source is repeatable, groups duplicate keys and reverses deterministically", async t => {
  t.mock.method(Math, "random", () => { throw new Error("ambient randomness used"); });
  const stdin = "a\nb\na\nc\nd\ne\nf\ng\nh\n";
  const files = { seed: Uint8Array.from({ length: 16 }, (_, i) => i) };
  const first = await run(["-R", "--random-source=seed"], stdin, files);
  const again = await run(["--sort=random", "--random-source", "seed"], stdin, files);
  const reverse = await run(["-Rr", "--random-source=seed"], stdin, files);
  assert.equal(first.exitCode, 0, first.stderr);
  assert.equal(again.exitCode, 0, again.stderr);
  assert.equal(reverse.exitCode, 0, reverse.stderr);
  assert.equal(first.stdout, again.stdout);
  assert.equal(reverse.stdout, first.stdout.trimEnd().split("\n").reverse().join("\n") + "\n");
  const rows = first.stdout.trimEnd().split("\n");
  assert.deepEqual([...rows].sort(), stdin.trimEnd().split("\n").sort());
  assert.equal(rows.lastIndexOf("a") - rows.indexOf("a"), 1);
  const different = await run(["-R", "--random-source=seed"], stdin, { seed: new Uint8Array(16).fill(255) });
  assert.equal(different.exitCode, 0, different.stderr);
  assert.notEqual(different.stdout, first.stdout);
  assert.deepEqual(await readFuseFile(first.fs, "/seed"), files.seed);
});

for (const files of [{}, { seed: new Uint8Array(15) }]) test(`random-source failure preserves destination (${Object.keys(files).length})`, async () => {
  const result = await run(["-R", "--random-source=seed", "-o/output"], "b\na\n", { ...files, output: "keep" });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes(Object.keys(files).length ? "end of file" : "No such file or directory"), result.stderr);
  assert.equal(Buffer.from(await readFuseFile(result.fs, "/output")).toString(), "keep");
});

test("unused random sources do not affect ordinary sorting", async () => {
  const result = await run(["--random-source=missing"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a\nb\n");
  assert.equal(result.stderr, "");
});

for (const option of ["--files0-from", "--random-source", "--parallel"]) test(`${option} requires an argument`, async () => {
  const result = await run([option]);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("requires an argument"), result.stderr);
});

test("file-list merging respects fan-in across many inputs", async () => {
  const files: Record<string, string> = {};
  const expected = Array.from({ length: 19 }, (_, index) => String(index).padStart(2, "0"));
  for (const name of expected) files[name] = `${name}\n`;
  files.list = [...expected].reverse().join("\0") + "\0";
  const result = await run(["--files0-from=list", "-m", "--batch-size=2"], "", files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected.join("\n") + "\n");
  assert.equal(result.stderr, "");
});

test("debug streams oversized key annotations without materializing records", async t => {
  t.mock.method(SortRecord.prototype, "materialize", () => { throw new Error("unbounded materialization"); });
  const padding = "x".repeat(40_000);
  const result = await run(["--debug", "-S1M", "-s", "-t:", "-k2,2n"], `${padding}:123tail\n`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, `${padding}:123tail\n${" ".repeat(padding.length + 1)}___\n`);
});

test("random-source keys keep the same order across resident and spilled records", async () => {
  const rows = Array.from({ length: 32 }, (_, i) => `${i % 8}:${"x".repeat(9000)}:${i}\n`);
  const files = { seed: new Uint8Array(16).fill(19) };
  const small = await run(["-s", "-t:", "-k1,1R", "--random-source=seed"], rows.join(""), files);
  const spilled = await run(["-s", "-S1M", "-t:", "-k1,1R", "--random-source=seed"], rows.join(""), files);
  assert.equal(small.exitCode, 0, small.stderr);
  assert.equal(spilled.exitCode, 0, spilled.stderr);
  assert.equal(small.stdout, spilled.stdout);
  const keys = [...new Set(small.stdout.trimEnd().split("\n").map(row => row[0]))];
  assert.equal(small.stdout, keys.flatMap(key => rows.filter(row => row[0] === key)).join(""));
});
