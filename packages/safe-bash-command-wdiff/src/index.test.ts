import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type ByteSource } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createWdiffCommand, type WdiffCommandsOptions } from "./index.js";
import packageMetadata from "../package.json" with { type: "json" };

async function compare(old: string | Uint8Array, next: string | Uint8Array, options: WdiffCommandsOptions = {}, args: (string | Uint8Array)[] = ["old", "new"], stdin: ByteSource = (async function* () {})(), signal = new AbortController().signal, env: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/old", typeof old === "string" ? new TextEncoder().encode(old) : old);
  await writeFuseFile(fs, "/new", typeof next === "string" ? new TextEncoder().encode(next) : next);
  const bytes: number[] = [];
  let stderr = "";
  const argumentValues = createCommandArguments(args.map(value => typeof value === "string" ? value : shellValueFromBytes(value)));
  const result = await createWdiffCommand(options).execute({
    command: "wdiff", args: argumentValues.args, argumentValues,
    cwd: "/", env, fs, signal, stdin,
    stdout: { async write(chunk) { bytes.push(...chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  return { code: result.exitCode, bytes, stdout: new TextDecoder().decode(Uint8Array.from(bytes)), stderr };
}

// GNU wdiff 1.2.2 documents -h/--help, -v/--version and -C/--copyright
// as successful immediate exits. Product identity belongs to this implementation.
test.each([
  ["-h", "Usage: wdiff"], ["--help", "Usage: wdiff"],
  ["-v", `wdiff (Safe Bash) ${packageMetadata.version}\n`],
  ["--version", `wdiff (Safe Bash) ${packageMetadata.version}\n`],
  ["-C", "Copyright (c) 2026 Poe Platform"], ["--copyright", "Copyright (c) 2026 Poe Platform"],
])("prints information and exits without reading input: %s", async (flag, expected) => {
  const stdin = async function* () { yield await Promise.reject<Uint8Array>(new Error("must not read stdin")); };
  for (const args of [[flag], ["missing", flag, "-", "--unknown"]]) {
    const result = await compare("", "", { limits: { maxInputBytes: 0, maxMatrixCells: 0 } }, args, stdin());
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain(expected);
    if (flag === "-C" || flag === "--copyright") expect(result.stdout).toContain("MIT License");
  }
});

test("help lists informational options and combined flags stop at the first immediate exit", async () => {
  const help = await compare("", "", {}, ["-hv"]);
  expect(help).toMatchObject({ code: 0, stderr: "" });
  for (const option of ["-h, --help", "-v, --version", "-C, --copyright"]) expect(help.stdout).toContain(option);
  expect(await compare("", "", {}, ["-ivh"]))
    .toMatchObject({ code: 0, stdout: `wdiff (Safe Bash) ${packageMetadata.version}\n`, stderr: "" });
});

test.each(["--version=yes", "--copyright=yes", "--help=yes", "--unknown", "-V"])("rejects invalid information options before input: %s", async flag => {
  const result = await compare("", "", {}, [flag, "-h", "missing", "other"]);
  expect(result).toMatchObject({ code: 2, stdout: "" });
  expect(result.stderr).toContain(flag);
});

test("information options after -- remain literal filenames", async () => {
  expect(await compare("", "", {}, ["--", "-v"]))
    .toMatchObject({ code: 2, stdout: "", stderr: "wdiff: expected two files (at most one stdin operand)\n" });
});

test("accepts an unambiguous statistics abbreviation", async () => {
  expect(await compare("a", "b", {}, ["--stat", "old", "new"]))
    .toMatchObject({ code: 1, stderr: "", stdout:
      "[-a-]{+b+}old: 1 word  0 0% common  0 0% deleted  1 100% changed\n" +
      "new: 1 word  0 0% common  0 0% inserted  1 100% changed\n" });
});

test("accepts abbreviated flags and marker options with separate or attached values", async () => {
  expect(await compare("A old", "a new", {}, ["--ig", "--start-d=<", "--end-d", ">", "--start-i=", "--end-i", "", "old", "new"]))
    .toMatchObject({ code: 1, stdout: "a <old> new", stderr: "" });
  expect(await compare("", "", {}, ["--h", "missing", "other"]))
    .toMatchObject({ code: 0, stderr: "", stdout: expect.stringContaining("Usage: wdiff") });
});

test.each(["--s", "--st", "--start", "--end", "--no", "--a", "--start=value"])("rejects ambiguous long-option prefixes: %s", async flag => {
  expect(await compare("a", "b", {}, [flag, "old", "new"]))
    .toMatchObject({ code: 2, stdout: "", stderr: `wdiff: option is ambiguous: ${flag}\n` });
});

test.each(["--start-d", "--end-d", "--start-i", "--end-i", "--start-delete"])("requires a marker argument: %s", async flag => {
  expect(await compare("a", "b", {}, ["old", "new", flag]))
    .toMatchObject({ code: 2, stdout: "", stderr: `wdiff: option requires an argument: ${flag}\n` });
});

test.each(["--stat=yes", "--ig=yes", "--h=yes"])("rejects arguments on abbreviated flags: %s", async flag => {
  expect(await compare("a", "b", {}, [flag, "old", "new"]))
    .toMatchObject({ code: 2, stdout: "", stderr: `wdiff: option does not take an argument: ${flag}\n` });
});

test("compares and preserves distinct non-UTF-8 words", async () => {
  const result = await compare(Uint8Array.of(0xff), Uint8Array.of(0xfe));
  expect(result.code).toBe(1);
  expect(result.bytes).toEqual([91, 45, 255, 45, 93, 123, 43, 254, 43, 125]);
});

test("preserves unchanged invalid bytes and embedded NUL", async () => {
  const bytes = Uint8Array.of(0xff, 0, 0xfe, 10);
  const result = await compare(bytes, bytes);
  expect(result.code).toBe(0);
  expect(result.bytes).toEqual([...bytes]);
});

test.each([
  ["a b a", "a a", "a [-b-] a", 1],
  ["", "one two", "{+one two+}", 1],
  ["one two", "", "[-one two-]", 1],
  [" a\t b\n", "\ta  b\r\n", "\ta  b\r\n", 0],
  ["", " \n", " \n", 0],
  ["a\u00a0b", "a b", "[-a\u00a0b-]{+a b+}", 1],
])("handles word edits and whitespace: %j to %j", async (old, next, stdout, code) => {
  expect(await compare(old, next)).toMatchObject({ stdout, code });
});

// GNU wdiff 1.2.2 --ignore-case contract: compare words without ASCII case,
// while retaining the spelling and whitespace from the second input.
test.each(["-i", "--ignore-case"])("ignores case with %s", async flag => {
  expect(await compare("The QUICK brown fox\n", "the quick BROWN FOX\n", {}, [flag, "old", "new"]))
    .toMatchObject({ code: 0, stdout: "the quick BROWN FOX\n", stderr: "" });
  expect(await compare("The OLD fox\n", "the NEW FOX\n", {}, ["old", flag, "new"]))
    .toMatchObject({ code: 1, stdout: "the [-OLD-] {+NEW+} FOX\n", stderr: "" });
});

test("keeps case significant by default and honors the option terminator", async () => {
  expect(await compare("WORD", "word"))
    .toMatchObject({ code: 1, stdout: "[-WORD-]{+word+}", stderr: "" });
  expect(await compare("WORD", "word", {}, ["--", "old", "new"]))
    .toMatchObject({ code: 1, stdout: "[-WORD-]{+word+}", stderr: "" });
  expect(await compare("WORD", "word", {}, ["--", "old", "new", "-i"]))
    .toMatchObject({ code: 2, stdout: "" });
  expect(await compare("WORD", "word", {}, ["-i", "--", "old", "new"]))
    .toMatchObject({ code: 0, stdout: "word", stderr: "" });
});

test("combines ignore-case with output selection and stdin", async () => {
  const stdin = async function* () { yield new TextEncoder().encode("The OLD fox\n"); };
  expect(await compare("", "the NEW FOX\n", {}, ["-i1", "-", "new"], stdin()))
    .toMatchObject({ code: 1, stdout: "the {+NEW+} FOX\n", stderr: "" });
});

test("ignore-case preserves non-ASCII bytes and embedded NUL", async () => {
  const result = await compare(Uint8Array.of(65, 0, 0xc0), Uint8Array.of(97, 0, 0xe0), {}, ["-i", "old", "new"]);
  expect(result).toMatchObject({ code: 1, stderr: "" });
  expect(result.bytes).toEqual([91, 45, 65, 0, 192, 45, 93, 123, 43, 97, 0, 224, 43, 125]);
  const unchanged = Uint8Array.of(97, 0, 0xff, 10);
  expect(await compare(Uint8Array.of(65, 0, 0xff, 10), unchanged, {}, ["-i", "old", "new"]))
    .toMatchObject({ code: 0, bytes: [...unchanged], stderr: "" });
});

// Recorded GNU wdiff 1.2.2 outputs, LC_ALL=C: both stdin spellings work on either side.
test.each(["", "-"])("consumes stdin as either operand with alias %j", async alias => {
  for (const [old, next, flags, stdout, code] of [
    ["old words\n", "New words\n", [], "[-old-]{+New+} words\n", 1],
    ["same words\n", "same words\n", [], "same words\n", 0],
    ["OLD words\n", "old words\n", ["-i"], "old words\n", 0],
    ["old words\n", "New words\n", ["--"], "[-old-]{+New+} words\n", 1],
  ] as const) {
    for (const first of [true, false]) {
      const source = async function* () { yield new TextEncoder().encode(first ? old : next); };
      expect(await compare(old, next, {}, [...flags, ...(first ? [alias, "new"] : ["old", alias])], source()))
        .toMatchObject({ code, stdout, stderr: "" });
    }
  }
});

test.each([["", ""], ["", "-"], ["-", ""], ["-", "-"]])("rejects two stdin operands before reading: %j, %j", async (old, next) => {
  const source = async function* () { yield await Promise.reject<Uint8Array>(new Error("must not read stdin")); };
  expect(await compare("", "", {}, [old, next], source())).toMatchObject({
    code: 2, stdout: "", stderr: "wdiff: expected two files (at most one stdin operand)\n",
  });
});

test.each([false, true])("bounds input and matrix allocation with ignore-case %s", async ignoreCase => {
  const flags = ignoreCase ? ["-i"] : [];
  await expect(compare("ab", "cd", { limits: { maxInputBytes: 3 } }, [...flags, "old", "new"])).rejects.toThrow("input byte limit");
  await expect(compare("a b", "a c", { limits: { maxMatrixCells: 8 } }, [...flags, "old", "new"])).rejects.toThrow("matrix cell limit");
  await expect(compare("ab", "", { limits: { maxInputBytes: 3 } }, [...flags, "old", "-"], (async function* () { yield Uint8Array.of(99, 100); })())).rejects.toThrow("input byte limit");
});

test("stops matrix work on cancellation without output", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel comparison");
  let checkpoints = 0;
  registerYieldCheckpoint(controller.signal, () => { if (++checkpoints === 3) controller.abort(reason); });
  await expect(compare("a b", "a c", {}, undefined, undefined, controller.signal)).rejects.toBe(reason);
});

test("allows cancellation while scanning a single large word", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel scan");
  registerYieldCheckpoint(controller.signal, () => controller.abort(reason));
  await expect(compare("x".repeat(32768), "", {}, undefined, undefined, controller.signal)).rejects.toBe(reason);
});

test("marks changed words and preserves unchanged prose", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/old", new TextEncoder().encode("The old contract ends today.\n"));
  await writeFuseFile(fs, "/new", new TextEncoder().encode("The new contract ends tomorrow.\n"));
  let stdout = "";
  const result = await createWdiffCommand().execute({
    command: "wdiff", args: createCommandArguments(["old", "new"]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write() {} },
  });
  expect(result.exitCode).toBe(1);
  expect(stdout).toBe("The [-old-] {+new+} contract ends [-today.-] {+tomorrow.+}\n");
});

// GNU wdiff 1.2.2 output selection and formatting contract.
const separator = "\n" + "=".repeat(70) + "\n";
test.each([
  [["-1"], "a {+new+} z\n"],
  [["--no-inserted"], "a [-old-] z\n"],
  [["-12"], "a" + separator + " z\n"],
  [["-3"], separator + " [-old-] {+new+}" + separator],
  [["-13"], separator + " new" + separator],
  [["-23"], separator + " old" + separator],
  [["-123"], ""],
  [["-w", "<del>", "-x</del>", "--start-insert=<ins>", "--end-insert", "</ins>"], "a <del>old</del> <ins>new</ins> z\n"],
  [["-p"], "a _\bo_\bl_\bd n\bne\bew\bw z\n"],
  [["--less-mode"], "a _\bo_\bl_\bd n\bne\bew\bw z\n"],
  [["--auto-pager"], "a [-old-] {+new+} z\n"],
])("supports output options %j", async (flags, stdout) => {
  expect(await compare("a old z\n", "a new z\n", {}, [...flags, "old", "new"])).toMatchObject({ code: 1, stdout, stderr: "" });
});

test("closes and reopens markers at newlines", async () => {
  expect(await compare("a\nb", "c\nd", {}, ["-n", "old", "new"])).toMatchObject({ code: 1, stdout: "[-a-]\n[-b-]{+c+}\n{+d+}" });
});

test("uses old whitespace when inserted words are hidden", async () => {
  expect(await compare("a\told\nz\n", "a new z ", {}, ["-2", "old", "new"])).toMatchObject({ code: 1, stdout: "a\t[-old-]\nz\n" });
});

test("less mode overstrikes internal whitespace but not newlines", async () => {
  expect(await compare("_ a\nb", "x y\nz", {}, ["-l", "old", "new"])).toMatchObject({ code: 1, stdout: "__\b _\ba\n_\bbx\bx \b y\by\nz\bz" });
});

test("encodes custom Unicode markers without changing input bytes", async () => {
  const result = await compare(Uint8Array.of(255), "", {}, ["-w", "«", "-x»,", "old", "new"]);
  expect(result.bytes).toEqual([194, 171, 255, 194, 187, 44]);
});

// Recorded GNU wdiff 1.2.2 / GNU diff 3.10 outputs, LC_ALL=C, with marker FF.
test.each([
  ["w", "start-delete", "a \xffold\nwords-] {+new\ntext+} z\n", "a \xffold-]\n\xffwords-] {+new+}\n{+text+} z\n"],
  ["x", "end-delete", "a [-old\nwords\xff {+new\ntext+} z\n", "a [-old\xff\n[-words\xff {+new+}\n{+text+} z\n"],
  ["y", "start-insert", "a [-old\nwords-] \xffnew\ntext+} z\n", "a [-old-]\n[-words-] \xffnew+}\n\xfftext+} z\n"],
  ["z", "end-insert", "a [-old\nwords-] {+new\ntext\xff z\n", "a [-old-]\n[-words-] {+new\xff\n{+text\xff z\n"],
])("preserves raw -%s / --%s markers and newline reopening", async (short, long, wrapped, unwrapped) => {
  for (const marker of ["ff", "feff", "c3", "efbbbf", "c3a9", "", "3c0a3e"]) {
    const value = Buffer.from(marker, "hex");
    for (const flags of [
      [`-${short}`, value],
      ...(value.length ? [[Buffer.concat([Buffer.from(`-${short}`), value])]] : []),
      [`--${long}`, value],
      [Buffer.concat([Buffer.from(`--${long}=`), value])],
    ]) {
      for (const avoidWraps of [false, true]) {
        const result = await compare("a old\nwords z\n", "a new\ntext z\n", {},
          [...(avoidWraps ? ["-n"] : []), ...flags, "old", "new"]);
        const expected = (avoidWraps ? unwrapped : wrapped).replaceAll("\xff", value.toString("latin1"));
        expect(result).toMatchObject({ code: 1, stderr: "", bytes: [...Buffer.from(expected, "latin1")] });
      }
    }
  }
});

test("preserves byte markers after combined short flags and abbreviated long options", async () => {
  const result = await compare(Uint8Array.of(0xfd), Uint8Array.of(0xfc), {}, [
    Uint8Array.of(45, 105, 119, 255), Uint8Array.of(...Buffer.from("--end-i="), 254), "old", "new",
  ]);
  expect(result).toMatchObject({ code: 1, stderr: "", bytes: [255, 253, 45, 93, 123, 43, 252, 254] });
});

test.each(["--unknown", "-w", "--printer=yes", "--toString"])("rejects invalid options %j", async flags => {
  expect(await compare("a", "b", {}, [flags])).toMatchObject({ code: 2, stdout: "" });
});


test.each(["-t", "--terminal", "-K"])("renders terminal emphasis with %s", async flag => {
  expect(await compare("old", "new", {}, [flag, "old", "new"], undefined, undefined, { TERM: "xterm-256color" }))
    .toMatchObject({ code: 1, stdout: "\x1b[4mold\x1b[24m\x1b[7mnew\x1b[27m", stderr: "" });
});

test("terminal rendering resets at newlines and surrounds custom markers", async () => {
  expect(await compare("a\nb", "", {}, ["-t", "-w<", "-x>", "old", "new"], undefined, undefined, { TERM: "xterm" }))
    .toMatchObject({ code: 1, stdout: "\x1b[4m<a\x1b[24m\n\x1b[4mb>\x1b[24m" });
});

test("dumb terminals retain markers and unsupported terminals fail before output", async () => {
  expect(await compare("old", "new", {}, ["-t", "old", "new"], undefined, undefined, { TERM: "dumb" }))
    .toMatchObject({ code: 1, stdout: "[-old-]{+new+}" });
  for (const env of [{}, { TERM: "unknown" }]) {
    expect(await compare("old", "new", {}, ["-K", "old", "new"], undefined, undefined, env))
      .toMatchObject({ code: 2, stdout: "" });
  }
});

test("less mode suppresses subsequent terminal selection", async () => {
  expect(await compare("a", "b", {}, ["-lt", "old", "new"]))
    .toMatchObject({ code: 1, stdout: "_\bab\bb" });
});

test("suppression retains the difference status even with no output", async () => {
  expect(await compare("a", "a", {}, ["-123", "old", "new"])).toMatchObject({ code: 0, stdout: "" });
  expect(await compare("a", "a", {}, ["-3", "old", "new"])).toMatchObject({ code: 0, stdout: separator });
  expect(await compare("a", "a", {}, ["old", "--no-deleted", "new"])).toMatchObject({ code: 0, stdout: "a" });
});

// GNU wdiff 1.2.2 split_diff routes each line by its first byte, including
// file headers; hunk headers and other unprefixed lines appear on both sides.
const unifiedDiff = "--- old\n+++ new\n@@ -1 +1 @@\n-a old z\n+a new z\n";
const unifiedOutput = "[--- old-]{+++ new+}\n@@ -1 +1 @@\na [-old-] {+new+} z\n";

test.each([[["-d"]], [["--diff-input", "-"]], [["-d", ""]]])("compares unified diff stdin with %j", async args => {
  const stdin = (async function* () { yield new TextEncoder().encode(unifiedDiff); })();
  expect(await compare("", "", {}, args, stdin)).toMatchObject({ code: 1, stdout: unifiedOutput, stderr: "" });
});

test("compares a unified diff file and supports existing output options", async () => {
  expect(await compare(unifiedDiff, "", {}, ["--diff-input", "old"]))
    .toMatchObject({ code: 1, stdout: unifiedOutput, stderr: "" });
  expect(await compare(" a old z\n-a\n+b\n", "", {}, ["-d1", "old"]))
    .toMatchObject({ code: 1, stdout: "a old z\n{+b+}\n", stderr: "" });
});

test("diff input preserves common lines, CRLF, empty input, and invalid bytes", async () => {
  for (const input of ["", " same\r\n@@ hunk @@\n", "\\ No newline at end of file\n"]) {
    expect(await compare(input, "", {}, ["-d", "old"]))
      .toMatchObject({ code: 0, stdout: input.startsWith(" ") ? input.slice(1) : input, stderr: "" });
  }
  expect((await compare(Uint8Array.of(32, 255, 0, 10), "", {}, ["-d", "old"])).bytes).toEqual([255, 0, 10]);
});

test("diff input rejects extra operands and retains input and matrix limits", async () => {
  expect(await compare("", "", {}, ["-d", "old", "new"])).toMatchObject({ code: 2, stdout: "" });
  await expect(compare("-a\n+b\n", "", { limits: { maxInputBytes: 5 } }, ["-d", "old"])).rejects.toThrow("EFBIG");
  await expect(compare("-a b\n+a c\n", "", { limits: { maxMatrixCells: 8 } }, ["-d", "old"])).rejects.toThrow("matrix cell limit");
});

test("diff input composes with case-insensitive comparison", async () => {
  expect(await compare("-Old\n+OLD\n", "", {}, ["-di", "old"]))
    .toMatchObject({ code: 0, stdout: "OLD\n", stderr: "" });
});

// Recorded with GNU wdiff 1.2.2 (Debian 1.2.2-5), LC_ALL=C.
const replacementStatistics = "old: 3 words  2 67% common  0 0% deleted  1 33% changed\n" +
  "new: 3 words  2 67% common  0 0% inserted  1 33% changed\n";

test.each(["-s", "--statistics"])("appends word statistics with %s", async flag => {
  expect(await compare("a old z\n", "a new z\n", {}, [flag, "old", "new"]))
    .toMatchObject({ code: 1, stdout: "a [-old-] {+new+} z\n" + replacementStatistics, stderr: "" });
});

test("statistics do not add a newline to the compared text", async () => {
  expect(await compare("a old z", "a new z", {}, ["-s", "old", "new"]))
    .toMatchObject({ code: 1, stdout: "a [-old-] {+new+} z" + replacementStatistics, stderr: "" });
});

test("statistics separate replacements from isolated insertions and deletions", async () => {
  expect(await compare("drop a old z\n", "a new extra z add\n", {}, ["-s123", "old", "new"]))
    .toMatchObject({ code: 1, stderr: "", stdout:
      "old: 4 words  2 50% common  1 25% deleted  1 25% changed\n" +
      "new: 5 words  2 40% common  1 20% inserted  2 40% changed\n" });
});

test.each([
  ["", "", 0, "old: 0 words\nnew: 0 words\n"],
  ["", "one", 1, "old: 0 words\nnew: 1 word  0 0% common  1 100% inserted  0 0% changed\n"],
  ["one", "", 1, "old: 1 word  0 0% common  1 100% deleted  0 0% changed\nnew: 0 words\n"],
  ["one", "one", 0, "old: 1 word  1 100% common  0 0% deleted  0 0% changed\nnew: 1 word  1 100% common  0 0% inserted  0 0% changed\n"],
  ["a b c d e f g h", "a", 1, "old: 8 words  1 12% common  7 88% deleted  0 0% changed\nnew: 1 word  1 100% common  0 0% inserted  0 0% changed\n"],
])("reports empty, singular, equal and rounded counts: %j to %j", async (old, next, code, stdout) => {
  expect(await compare(old, next, {}, ["-s123", "old", "new"]))
    .toMatchObject({ code, stdout, stderr: "" });
});

test.each(["", "-"])("statistics honor case folding and stdin labels with alias %j", async alias => {
  for (const flag of ["-s", "-s123", "-is123"]) {
    const same = flag === "-is123";
    for (const first of [true, false]) {
      const stdin = (async function* () { yield new TextEncoder().encode(first ? "ONE\n" : "one\n"); })();
      expect(await compare("ONE\n", "one\n", {}, [flag, ...(first ? [alias, "new"] : ["old", alias])], stdin))
        .toMatchObject({ code: same ? 0 : 1, stderr: "", stdout:
          (flag === "-s" ? "[-ONE-]{+one+}\n" : "") +
          `${first ? "(null)" : "old"}: 1 word  ${same ? "1 100%" : "0 0%"} common  0 0% deleted  ${same ? "0 0%" : "1 100%"} changed\n` +
          `${first ? "new" : "(null)"}: 1 word  ${same ? "1 100%" : "0 0%"} common  0 0% inserted  ${same ? "0 0%" : "1 100%"} changed\n` });
    }
  }
});

test("statistics compose with unified diff input", async () => {
  expect(await compare("-a\n+b\n", "", {}, ["-ds123", "old"]))
    .toMatchObject({ code: 1, stderr: "", stdout:
      "(null): 1 word  0 0% common  0 0% deleted  1 100% changed\n" +
      "(null): 1 word  0 0% common  0 0% inserted  1 100% changed\n" });
});

test("statistics retain resource limits and reject option values", async () => {
  await expect(compare("ab", "cd", { limits: { maxInputBytes: 3 } }, ["-s", "old", "new"]))
    .rejects.toThrow("input byte limit");
  await expect(compare("a b", "a c", { limits: { maxMatrixCells: 8 } }, ["-s123", "old", "new"]))
    .rejects.toThrow("matrix cell limit");
  expect(await compare("a", "b", {}, ["--statistics=yes", "old", "new"]))
    .toMatchObject({ code: 2, stdout: "", stderr: "wdiff: option does not take an argument: --statistics=yes\n" });
});

test.each([16383, 16384, 16385])("preserves long changed byte words across checkpoints (%s)", async length => {
  const old = new Uint8Array(length).fill(255);
  const next = new Uint8Array(length).fill(254);
  let checkpoints = 0;
  const controller = new AbortController();
  registerYieldCheckpoint(controller.signal, () => { checkpoints++; });
  const result = await compare(old, next, { limits: { maxMatrixCells: 4 } }, undefined, undefined, controller.signal);
  expect(result.code).toBe(1);
  expect(result.bytes).toEqual([91, 45, ...old, 45, 93, 123, 43, ...next, 43, 125]);
  expect(checkpoints).toBe(length === 16383 ? 8 : length === 16384 ? 10 : 12);
});
