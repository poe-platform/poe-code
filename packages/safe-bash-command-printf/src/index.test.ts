import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { CommandRegistry, toByteSource, type CommandDefinition } from "safe-bash-contracts";
import { createPrintfCommand, createPrintfCommands, printfCommands } from "./index.js";

async function run(command: CommandDefinition, args: string[], env: Record<string, string> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({command: "printf", args, cwd: "/", env,
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(new Uint8Array()),
    stdout: {async write(bytes) {stdout.push(bytes.slice());}},
    stderr: {async write(bytes) {stderr.push(bytes.slice());}},
    signal: new AbortController().signal});
  return {...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString()};
}

test("command factories retain formatting and enforce configured allocation limits", async () => {
  assert.equal(createPrintfCommands().length, 1);
  assert.deepEqual(await run(createPrintfCommand(), ["%.0f", "9007199254740993"]),
    {exitCode: 0, stdout: "9007199254740993", stderr: ""});
  for (const format of ["%9s", "%*s", "%.5f"]) {
    const command = createPrintfCommand({limits: {maxWidth: 8, maxPrecision: 4}});
    const result = await run(command, [format, ...(format === "%*s" ? ["9"] : []), "2"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /format width or precision is too large/);
  }
  assert.throws(() => createPrintfCommand({limits: {maxWidth: -1}}), RangeError);
  assert.throws(() => createPrintfCommand({limits: {maxPrecision: NaN}}), RangeError);
});

test("printf plugin rejects duplicate registration and supports explicit replacement", () => {
  const registry = new CommandRegistry(createPrintfCommands());
  const original = registry.get("printf");
  const host = {commands: registry, use() {}, registerFileSystem() {}};
  assert.throws(() => printfCommands().setup(host), /Command already registered: printf/);
  assert.equal(registry.get("printf"), original);
  printfCommands({replace: true}).setup(host);
  assert.notEqual(registry.get("printf"), original);
  assert.equal(registry.get("printf")?.name, "printf");
});

test("timestamp directives retain strftime widths, case flags and lowercase meridians", async () => {
  // Recorded C-locale Bash strftime results at the Unix epoch in UTC.
  assert.deepEqual(await run(createPrintfCommand(), [
    "%(%5Y|%_5Y|%^B|%#B|%P|%p|%Y-%m-%d|%5EY|%_0_5Y)T", "0"
  ]), {exitCode: 0, stdout: "01970| 1970|JANUARY|JANUARY|am|AM|1970-01-01|01970| 1970", stderr: ""});
});

test("timestamp widths honor caller limits", async () => {
  const result = await run(createPrintfCommand({ limits: { maxWidth: 1_000_000 } }), ["%(%1000001Y)T", "0"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /format width/);
});

// Recorded Bash/glibc UTF-8 locale behavior; no native commands run in tests.
test("numeric locales parse decimal operands and group integer output", async () => {
  for (const [locale, format, value, stdout, error] of [
    ["de_DE.UTF-8", "%.1f", "1,5", "1,5", false],
    ["de_DE.UTF-8", "%'d", "1234567", "1.234.567", false],
    ["de_DE.UTF-8", "%'u", "18446744073709551615", "18.446.744.073.709.551.615", false],
    ["de_DE.UTF-8", "%'.10d", "1234567", "0001.234.567", false],
    ["de_DE.UTF-8", "%'012d", "1234567", "0001.234.567", false],
    ["de_DE.UTF-8", "%'14.2f", "1234567,5", "  1.234.567,50", false],
    ["de_DE.UTF-8", "%'+014.2f", "1234567,5", "+01.234.567,50", false],
    ["de_DE.UTF-8", "%'-.2f", "-1234567,5", "-1.234.567,50", false],
    ["de_DE.UTF-8", "%'.6g", "12345", "12.345", false],
    ["de_DE.UTF-8", "%'e", "1234567", "1,234567e+06", false],
    ["de_DE.UTF-8", "%#.0f", "2", "2,", false],
    ["de_DE.UTF-8", "%a", "0x1,8p1", "0xcp-2", false],
    ["de_DE.UTF-8", "%.1a", "1,1", "0x8,dp-3", false],
    ["de_DE.UTF-8", "%'x", "1234567", "12d.687", false],
    ["de_DE.UTF-8", "%'.1f", "-0", "-0,0", false],
    ["de_DE.UTF-8", "%'08F", "inf", "     INF", false],
    ["de_DE.UTF-8", "%.1f", "1.5", "1,0", true],
    ["de_DE.UTF-8", "%.1f", "1,5.2", "1,5", true],
    ["de_DE.UTF-8", "%.1f", "1.234,5", "1,0", true],
    ["de_DE.UTF-8", "%.1f", "'é", "233,0", false],
    ["fr_FR.UTF-8", "%'.10d", "1234567", "0001\u202f234\u202f567", false],
    ["fr_FR.UTF-8", "%'014d", "1234567", "01\u202f234\u202f567", false],
    ["en_US.UTF-8", "%'d", "1234567", "1,234,567", false],
    ["en_IN.UTF-8", "%'d", "123456789", "12,34,56,789", false],
    ["C", "%'d", "1234567", "1234567", false],
    ["C.UTF-8", "%.1f", "1.5", "1.5", false],
    ["POSIX", "%.1f", "1,5", "1.0", true],
    ["invalid_locale", "%'d", "1234567", "1234567", false],
  ] as const) {
    assert.deepEqual(await run(createPrintfCommand(), [format, value], {LC_NUMERIC: locale}), {
      exitCode: error ? 1 : 0, stdout,
      stderr: error ? `printf: '${value}': invalid number\n` : "",
    }, `${locale} ${format} ${value}`);
  }
});

test("public command applies Bash integer grouping through the Rust Wasm helper", async () => {
  assert.deepEqual(await run(createPrintfCommand(), ["%'+16.9x|%'#o", "1234567", "1234567"],
    {LC_ALL: "en_US.utf8"}),
  {exitCode: 0, stdout: "      00012d,687|04,553,207", stderr: ""});
  assert.deepEqual(await run(createPrintfCommand(), ["%'X|%'o", "1234567", "1234567"],
    {LC_ALL: "C"}),
  {exitCode: 0, stdout: "12D687|4553207", stderr: ""});
});

test("numeric locale precedence is independent of the character locale", async () => {
  for (const env of [
    { LANG: "de_DE.UTF-8" },
    { LANG: "C", LC_NUMERIC: "de_DE.UTF-8", LC_CTYPE: "C" },
    { LC_ALL: "de_DE.UTF-8", LC_NUMERIC: "C" },
    { LC_ALL: "", LC_NUMERIC: "", LANG: "de_DE.UTF-8" },
  ]) {
    assert.deepEqual(await run(createPrintfCommand(), ["%.1f", "1,5"], env),
      { exitCode: 0, stdout: "1,5", stderr: "" });
  }
  assert.deepEqual(await run(createPrintfCommand(), ["%.1f", "1.5"], { LC_ALL: "C", LC_NUMERIC: "de_DE.UTF-8" }),
    { exitCode: 0, stdout: "1.5", stderr: "" });
});

// Recorded Bash/glibc results; numeric operand length does not change its value.
test("long floating operands preserve output, status, and invalid suffix diagnostics", async () => {
  for (const zeros of [4095, 4096, 20000]) {
    const operand = "0".repeat(zeros) + "1";
    assert.deepEqual(await run(createPrintfCommand(), ["%.1f|%g", operand, "1"]),
      {exitCode: 0, stdout: "1.0|1", stderr: ""});
    assert.deepEqual(await run(createPrintfCommand(), ["%g", operand + "x"]),
      {exitCode: 1, stdout: "1", stderr: `printf: '${operand}x': invalid number\n`});
  }
});
