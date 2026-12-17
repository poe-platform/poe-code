import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type ShellValue } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { createPrintfCommand } from "./index.js";

async function run(values: ShellValue[], env: Record<string, string>) {
  const argumentValues = createCommandArguments(values);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createPrintfCommand().execute({
    command: "printf", args: argumentValues.args, argumentValues, env: { TZ: "UTC0", ...env }, cwd: "/",
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(new Uint8Array()), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

// Bash/glibc LC_TIME results; wide formats also follow the package's character-count contract.
for (const [locale, format, expected] of [
  ["fr_FR.UTF-8", "%A %B|%c|%x|%X", "vendredi janvier|ven. 05 janv. 2024 10:20:30|05/01/2024|10:20:30"],
  ["ja_JP.UTF-8", "%EC|%Ey|%EY|%Ex|%Od %Om %OH", "令和|06|令和06年|令和06年01月05日|五 一 十"],
  ["C.UTF-8", "%a %b|%c|%x|%X|%EY|%Od", "Fri Jan|Fri Jan  5 10:20:30 2024|01/05/24|10:20:30|2024|05"],
  ["en_US.UTF-8", "%c|%x|%X", "Fri 05 Jan 2024 10:20:30 AM UTC|01/05/2024|10:20:30 AM"],
] as const) test(`timestamps honor ${locale}`, async () => {
  assert.deepEqual(await run([`%(${format})T`, "1704450030"], { LC_TIME: locale }),
    { exitCode: 0, stdout: Buffer.from(expected), stderr: "" });
});

test("time locale precedence and timezone remain independent of LC_CTYPE", async () => {
  assert.deepEqual(await run(["%(%A %x %X)T", "1704497400"], { LANG: "ja_JP.UTF-8", LC_TIME: "fr_FR.UTF-8", LC_CTYPE: "C", TZ: "Europe/Paris" }),
    { exitCode: 0, stdout: Buffer.from("samedi 06/01/2024 00:30:00"), stderr: "" });
  assert.deepEqual(await run(["%(%A)T", "1704450030"], { LC_ALL: "C", LC_TIME: "fr_FR.UTF-8" }),
    { exitCode: 0, stdout: Buffer.from("Friday"), stderr: "" });
});

for (const [locale, hex, escape, point] of [
  ["fr_FR.ISO-8859-1", "e9", "\\u00e9", 233],
  ["fr_FR.ISO-8859-15", "a4", "\\u20ac", 8364],
  ["ja_JP.EUC-JP", "a4a2", "\\u3042", 12354],
  ["ja_JP.SHIFT_JIS", "82a0", "\\u3042", 12354],
] as const) test(`legacy character operations preserve ${locale} bytes`, async () => {
  const bytes = Buffer.from(hex, "hex");
  const raw = shellValueFromBytes(bytes);
  const quoted = shellValueFromBytes(Buffer.concat([Buffer.from("'"), bytes]));
  const result = await run(["%b|%q|%d|%3.1S|%lc|%s", escape, raw, quoted, raw, raw, raw], { LC_CTYPE: locale });
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: Buffer.concat([
    bytes, Buffer.from("|"), bytes, Buffer.from(`|${point}|  `), bytes, Buffer.from("|"), bytes, Buffer.from("|"), bytes,
  ]) });
});

test("legacy escapes preserve raw bytes, stop, and unrepresentable Unicode literals", async () => {
  assert.deepEqual(await run(["\\u00e9|%b|ignored", "\\xe9\\u3042\\cignored"], { LC_ALL: "fr_FR.ISO-8859-1" }),
    { exitCode: 0, stdout: Buffer.from("e97ce95c7533303432", "hex"), stderr: "" });
});

test("time names use the LC_TIME codeset", async () => {
  assert.deepEqual(await run(["%(%A)T", "1704450030"], { LC_TIME: "ja_JP.EUC-JP", LC_CTYPE: "C.UTF-8" }),
    { exitCode: 0, stdout: Buffer.from("b6e2cdcbc6fc", "hex"), stderr: "" });
});

test("mixed legacy quoting preserves printable units and escapes invalid bytes", async () => {
  for (const [locale, input, expected] of [
    ["fr_FR.ISO-8859-1", "61e9807a", "242761e95c3230307a27"],
    ["ja_JP.EUC-JP", "a4a2ff", "2427a4a25c33373727"],
    ["ja_JP.EUC-JP", "a4", "24275c32343427"],
  ]) {
    assert.deepEqual(await run(["%q", shellValueFromBytes(Buffer.from(input!, "hex"))], { LC_ALL: locale! }),
      { exitCode: 0, stdout: Buffer.from(expected!, "hex"), stderr: "" });
  }
});

test("character precedence preserves C and UTF-8, and unsupported codesets fail before output", async () => {
  for (const [env, expected] of [
    [{ LC_ALL: "C", LC_CTYPE: "fr_FR.ISO-8859-1" }, "\\u00E9"],
    [{ LC_ALL: "", LC_CTYPE: "C.UTF-8", LANG: "fr_FR.ISO-8859-1" }, "é"],
  ] as const) {
    assert.deepEqual(await run(["%b", "\\u00e9"], env), { exitCode: 0, stdout: Buffer.from(expected), stderr: "" });
  }
  assert.deepEqual(await run(["prefix%s", "value"], { LC_CTYPE: "ja_JP.ISO-2022-JP" }),
    { exitCode: 1, stdout: Buffer.alloc(0), stderr: "printf: unsupported character locale: ja_JP.ISO-2022-JP\n" });
});

test("legacy scans yield and preserve cancellation reasons", async () => {
  const { registerYieldCheckpoint } = await import("safe-bash-contracts/yield");
  const { encodeLocale, legacyEscapes, legacyQuote, legacyWide } = await import("./character-locale.js");
  for (const operation of [
    (signal: AbortSignal) => encodeLocale("é".repeat(4096), "latin1", signal),
    (signal: AbortSignal) => legacyEscapes("\\u00e9".repeat(4096), "latin1", signal),
    (signal: AbortSignal) => legacyQuote(Buffer.alloc(4096, 0xe9), "latin1", signal, false),
    (signal: AbortSignal) => legacyWide(Buffer.alloc(4096, 0xe9), "latin1", false, 1, signal),
  ]) {
    const controller = new AbortController();
    const reason = new Error("stop legacy conversion");
    let calls = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++calls === 2) controller.abort(reason); });
    await assert.rejects(operation(controller.signal), error => error === reason);
    assert.equal(calls, 2);
  }
});
