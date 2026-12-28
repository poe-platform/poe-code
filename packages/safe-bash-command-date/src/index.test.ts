import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, statFusePath, type FuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "./index.js";

test("date help works through the standalone portable factory", async () => {
 const values = createCommandArguments(["--help"]);
 let output = "";
 const result = await createDateCommand().execute({
  command: "date", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
  stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 0, output);
 assert.ok(output.length > 0);
});

async function run(args: string[], fs: FuseFileSystem = createMemoryFuseFileSystem(), env: Record<string, string> = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createDateCommand().execute({
    command: "date", args: values.args, argumentValues: values, cwd: "/", env, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

import { FsError } from "safe-bash-contracts";
import { evalSyncDate } from "./date.js";

test("GNU military timezone letters work in both date execution paths", async () => {
  for (const [suffix, stdout] of [
    ["B", "07:00:00\n"], ["L", "22:00:00\n"], ["N", "10:00:00\n"],
    ["T", "16:00:00\n"], ["X", "20:00:00\n"], ["Z", "09:00:00\n"],
  ]) {
    const args = ["-u", "-d", `09:00${suffix}`, "+%T"];
    assert.deepEqual(await run(args), { exitCode: 0, stdout, stderr: "" });
    assert.equal(evalSyncDate(args, undefined, undefined, undefined, () => undefined), stdout);
  }
});

test("date parses its own default output", async () => {
  const original = await run(["-u", "-d", "@1704450030"]);
  assert.equal(original.exitCode, 0);
  assert.deepEqual(await run(["-u", "-d", original.stdout.trim(), "+%s"]), {
    exitCode: 0, stdout: "1704450030\n", stderr: ""
  });
});

for (const [input, format, expected] of [
  ["Fri, 5 Jan 2024", "%F", "2024-01-05\n"],
  ["Friday January 5 2024", "%F", "2024-01-05\n"],
  ["fri 2024-01-05", "%F", "2024-01-05\n"],
  ["Jan 5 2024", "%F", "2024-01-05\n"],
  ["5 Jan 2024", "%F", "2024-01-05\n"],
  ["5-Jan-2024", "%F", "2024-01-05\n"],
  ["January 5, 2024 3pm", "%FT%T", "2024-01-05T15:00:00\n"],
  ["Fri Jan  5 10:20:30 UTC 2024", "%s", "1704450030\n"],
  ["2024-01-05 next week", "%F", "2024-01-12\n"],
  ["2024-01-05 last month", "%F", "2023-12-05\n"],
  ["2024-01-05 next year", "%F", "2025-01-05\n"],
  ["2024-01-05 yesterday", "%F", "2024-01-04\n"],
  ["2024-01-05 tomorrow 10:00", "%FT%T", "2024-01-06T10:00:00\n"],
  ["2024-01-05 fortnight", "%F", "2024-01-19\n"],
  ["next month", "ok", "ok\n"],
  ["last sunday", "ok", "ok\n"],
  ["monday", "ok", "ok\n"],
] as const) {
  test(`date parses ${input} in both execution paths`, async () => {
    const args = ["-u", "-d", input, "+" + format];
    assert.deepEqual(await run(args), { exitCode: 0, stdout: expected, stderr: "" });
    assert.equal(evalSyncDate(args, undefined, undefined, undefined, () => undefined), expected);
  });
}

for (const [args, expected] of [
  [["-u", "-r", "1700000000", "+%F"], "2023-11-14\n"],
  [["-u", "-r", "-0.25", "+%s.%N"], "-1.750000000\n"],
  [["-uj", "-r", "1700000000", "-v+1d", "+%F"], "2023-11-15\n"],
  [["-u", "-d", "2024-01-31", "-v+1m", "+%F"], "2024-02-29\n"],
  [["-u", "-d", "2024-02-29", "-v+1y", "+%F"], "2025-02-28\n"],
  [["-u", "-d", "2024-01-15", "-v1d", "-v+1m", "-v-1d", "+%F"], "2024-01-31\n"],
  [["-u", "-d", "2024-01-15", "-v+1w", "-v+2H", "-v+3M", "-v+4S", "+%F %T"], "2024-01-22 02:03:04\n"],
  [["-u", "-d", "2024-01-15", "-v2025y", "-v2m", "-v1d", "-v12H", "-v30M", "-v45S", "+%F %T"], "2025-02-01 12:30:45\n"],
  [["-u", "-d", "2024-01-15", "-v0w", "+%F"], "2024-01-14\n"],
  [["-u", "-d", "2024-01-15", "-v+Sun", "+%F"], "2024-01-21\n"],
] as [string[], string][]) {
  test(`BSD date ${args.join(" ")}`, async () => {
    assert.deepEqual(await run(args), { exitCode: 0, stdout: expected, stderr: "" });
    assert.equal(evalSyncDate(args, undefined, undefined, undefined, () => undefined), args.includes("-r") ? undefined : expected);
  });
}

for (const unit of "ymwdHMS") {
  for (const sign of ["+", "-"]) {
    test(`BSD date ${sign}0${unit} preserves the second DST occurrence and nanoseconds`, async () => {
      const args = ["-d", "@1730615400.123456789", `-v${sign}0${unit}`, "+%s.%N %z"];
      const env = { TZ: "EST5EDT,M3.2.0,M11.1.0" };
      const stdout = "1730615400.123456789 -0500\n";
      assert.equal(evalSyncDate(args, env.TZ), stdout);
      assert.deepEqual(await run(args, createMemoryFuseFileSystem(), env), { exitCode: 0, stdout, stderr: "" });
    });
  }
}

test("date reference files take priority and only ENOENT permits epoch fallback", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/1700000000", new Uint8Array());
  const { mtimeNs } = await statFusePath(fs, "/1700000000");
  assert.notEqual(mtimeNs, undefined);
  const expected = `${mtimeNs! / 1_000_000_000n}\n`;
  assert.equal((await run(["-r", "1700000000", "+%s"], fs)).stdout, expected);
  assert.equal((await run(["--reference", "1700000001", "+%s"], fs)).exitCode, 1);
  const denied = { ...fs, async lookup() { throw new FsError("EACCES"); } };
  assert.equal((await run(["-r", "1700000001"], denied)).exitCode, 1);
  for (const value of ["1e3", "1.", "NaN", " 100", "missing"]) assert.equal((await run(["-r", value])).exitCode, 1);
  for (const value of ["+1q", "1.5d", "32d", "13m", "24H", "60M", "60S", "7w", "99999999999999999y", ""]) {
    assert.equal((await run(["-v", value])).exitCode, 1, value);
  }
});

for (const [reference, adjustment, expected] of [
  ["1709969400", "+1d", "2024-03-10 03:30:00 -0400\n"],
  ["1730525400", "+1d", "2024-11-03 01:30:00 -0400\n"],
  ["1700000000", "25y", "2025-11-14 17:13:20 -0500\n"],
  ["1700000000", "125y", "2025-11-14 17:13:20 -0500\n"],
  ["1700000000", "69y", "1969-11-14 17:13:20 -0500\n"],
] as const) {
  test(`BSD calendar adjustment handles ${reference} ${adjustment}`, async () => {
    const args = ["-r", reference, "-v" + adjustment, "+%F %T %z"];
    const env = { TZ: "America/New_York" };
    assert.deepEqual(await run(args, createMemoryFuseFileSystem(), env), { exitCode: 0, stdout: expected, stderr: "" });
    assert.equal(evalSyncDate(args, env.TZ, undefined, undefined, () => undefined), args.includes("-r") ? undefined : expected);
  });
}

for (const [input, expected] of [
  ["10:20", "10:20:00\n"],
  ["10am", "10:00:00\n"],
  ["12:30pm", "12:30:00\n"],
  ["today 00:00", "00:00:00\n"],
  ["2024-01-05 10:20 a.m.", "10:20:00\n"],
] as const) {
  test(`date accepts time of day: ${input}`, async () => {
    const args = ["-u", "-d", input, "+%T"];
    assert.deepEqual(await run(args), { exitCode: 0, stdout: expected, stderr: "" });
    assert.equal(evalSyncDate(args, undefined), expected);
  });
}

for (const [name, epoch, expected] of [
  ["Australia/Sydney", "1719756000", "AEST"],
  ["America/St_Johns", "1704412800", "NST"],
  ["Europe/Paris", "1720000000", "CEST"],
  ["Asia/Shanghai", "0", "CST"],
] as const) {
  test(`date uses IANA abbreviations for ${name} in both execution paths`, async () => {
    const args = ["-d", "@" + epoch, "+%Z"];
    assert.deepEqual(await run(args, createMemoryFuseFileSystem(), { TZ: name }),
      { exitCode: 0, stdout: expected + "\n", stderr: "" });
    assert.equal(evalSyncDate(args, name), expected + "\n");
    const result = await run(args.slice(0, 2), createMemoryFuseFileSystem(), { TZ: name });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes(" " + expected + " "), result.stdout);
  });
}

for (const [input, format, expected] of [
  ["Jan 5 2024", "%F", "2024-01-05\n"],
  ["5 Jan 2024", "%F", "2024-01-05\n"],
  ["5-Jan-2024", "%F", "2024-01-05\n"],
  ["January 5, 2024 3pm", "%FT%T", "2024-01-05T15:00:00\n"],
  ["Fri Jan  5 10:20:30 UTC 2024", "%s", "1704450030\n"],
] as const) {
  test(`date accepts month-name input ${input} in async and sync execution`, async () => {
    const args = ["-u", "-d", input, `+${format}`];
    assert.deepEqual(await run(args), { exitCode: 0, stdout: expected, stderr: "" });
    assert.equal(evalSyncDate(args, undefined, undefined, undefined, () => undefined), expected);
  });
}


for (const [mtimeNs, expected] of [
  [1700000000123456789n, "1700000000.123456789\n"],
  [-1700000000123456789n, "-1700000001.876543211\n"],
  [1700000000123000000n, "1700000000.123000000\n"],
] as const) {
  test(`reference dates retain exact metadata ${mtimeNs} through async fallback`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/stamp", new Uint8Array());
    const core = memory;
    const fs = { ...core, async lookup(...args: Parameters<typeof core.lookup>) {
      const entry = await core.lookup(...args);
      return { ...entry, attr: { ...entry.attr, mtimeNs } };
    } };
    const args = ["-u", "-r", "/stamp", "+%s.%N"];
    assert.deepEqual(await run(args, fs), { exitCode: 0, stdout: expected, stderr: "" });
    assert.equal(evalSyncDate(args, undefined, undefined, undefined, () => Number(mtimeNs) / 1e6), undefined);
  });
}

test("reference sync fallback preserves missing-file and permission behavior", async () => {
  const args = ["-u", "-r", "-0.25", "+%s.%N"];
  const fs = createMemoryFuseFileSystem();
  assert.equal(evalSyncDate(args, undefined, undefined, undefined, () => undefined), undefined);
  assert.deepEqual(await run(args, fs), { exitCode: 0, stdout: "-1.750000000\n", stderr: "" });
  const denied = { ...fs, async lookup() { throw new FsError("EACCES"); } };
  assert.equal(evalSyncDate(args, undefined, undefined, undefined, () => { throw new FsError("EACCES"); }), undefined);
  const result = await run(args, denied);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("EACCES"), result.stderr);
});

for (const [env, expected] of [
  [{ LANG: "fr_FR.UTF-8" }, "vendredi janvier"],
  [{ LANG: "ja_JP", LC_TIME: "fr_FR.UTF-8" }, "vendredi janvier"],
  [{ LANG: "fr_FR", LC_TIME: "ja_JP", LC_ALL: "C" }, "Friday January"],
  [{ LC_ALL: "", LC_TIME: "fr_FR" }, "vendredi janvier"],
] as [Record<string, string>, string][]) {
  test(`date locale precedence ${JSON.stringify(env)}`, async () => {
    const args = ["-u", "-d", "2024-01-05", "+%A %B"];
    assert.deepEqual(await run(args, createMemoryFuseFileSystem(), env), { exitCode: 0, stdout: expected + "\n", stderr: "" });
    assert.equal(evalSyncDate(args, undefined, undefined, undefined, undefined, undefined, env.LC_ALL || env.LC_TIME || env.LANG), expected + "\n");
  });
}

test("RFC email dates remain in English under LC_ALL", async () => {
  assert.deepEqual(await run(["-u", "-d", "2024-01-05", "-R"], createMemoryFuseFileSystem(), { LC_ALL: "fr_FR" }), {
    exitCode: 0, stdout: "Fri, 05 Jan 2024 00:00:00 +0000\n", stderr: "",
  });
});

// Recorded GNU date output; exercise both the command and synchronous shell path.
for (const [seconds, locale, format, stdout] of [
  ["-62135596800", "C", "%c|%Ec|%Y|%F", "Mon Jan  1 00:00:00 1|Mon Jan  1 00:00:00 1|0001|0001-01-01\n"],
  ["-62135596800", "en_US.utf8", "%x|%Ex|%_40c", "01/01/1|01/01/1|            Mon 01 Jan 1 12:00:00 AM UTC\n"],
  ["-62198755200", "C", "%x|%Ex|%D|%Y", "01/01/99|01/01/99|01/01/01|-001\n"],
  ["-62198755200", "en_US.utf8", "%x|%Ex|%D|%Y", "01/01/-1|01/01/-1|01/01/01|-001\n"],
] as const) {
  test(`date locale composite years in ${locale} at @${seconds}`, async () => {
    const args = ["-u", "-d", `@${seconds}`, "+" + format];
    assert.deepEqual(await run(args, createMemoryFuseFileSystem(), { LC_ALL: locale }), { exitCode: 0, stdout, stderr: "" });
    assert.equal(evalSyncDate(args, undefined, undefined, undefined, undefined, undefined, locale), stdout);
  });
}

test("date localizes default output and streamed date files", async () => {
  const env = { LC_TIME: "ja_JP.UTF-8" };
  assert.deepEqual(await run(["-u", "-d", "2024-01-05 10:20:30"], createMemoryFuseFileSystem(), env), {
    exitCode: 0, stdout: "2024年  1月  5日 金曜日 10:20:30 UTC\n", stderr: "",
  });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/dates", new TextEncoder().encode("2024-01-05\n2019-05-01\n"));
  const args = ["-u", "-f", "/dates", "+%EY %Od"];
  assert.deepEqual(await run(args, fs, env), {
    exitCode: 0, stdout: "令和06年 五\n令和元年 一\n", stderr: "",
  });
  assert.equal(evalSyncDate(args, undefined, undefined, () => new TextEncoder().encode("2024-01-05\n2019-05-01\n"), undefined, undefined, env.LC_TIME), "令和06年 五\n令和元年 一\n");
  assert.equal(evalSyncDate(["-u", "-d", "2024-01-05", "-R"], undefined, undefined, undefined, undefined, undefined, env.LC_TIME), "Fri, 05 Jan 2024 00:00:00 +0000\n");
});

for (const option of ["-u", "--utc", "--universal", "--uct"]) {
  test(`date ${option} overrides virtual TZ in async execution`, async () => {
    const env = { TZ: "XXX-2" };
    const fs = createMemoryFuseFileSystem();
    assert.deepEqual(await run(["-d", "@0", "+%z"], fs, env), {
      exitCode: 0, stdout: "+0200\n", stderr: "",
    });
    assert.deepEqual(await run([option, "-d", "@0", "+%z"], fs, env), {
      exitCode: 0, stdout: "+0000\n", stderr: "",
    });
    assert.deepEqual(env, { TZ: "XXX-2" });
  });

  test(`date ${option} overrides virtual TZ in sync execution`, () => {
    assert.equal(evalSyncDate([option, "-d", "@0", "+%z"], "XXX-2"), "+0000\n");
  });
}

for (const [args, diagnostic] of [
  [["--uct=value", "-d", "@0", "+%z"], "option does not allow an argument: --uct"],
  [["--uct=", "-d", "@0", "+%z"], "option does not allow an argument: --uct"],
  [["--uct", "-d", "@0", "-R", "+%z"], "multiple output formats specified"],
  [["--uct", "-d", "@0", "+%z", "+%s"], "extra operand '+%s'\nTry 'date --help' for more information."],
  [["--uct", "-d", "@0", "--reference=/stamp"], "--date and --reference are mutually exclusive"],
] as [string[], string][]) {
  test(`date rejects ${args.join(" ")}`, async () => {
    assert.deepEqual(await run(args, createMemoryFuseFileSystem(), { TZ: "XXX-2" }), {
      exitCode: 1, stdout: "", stderr: `date: ${diagnostic}\n`,
    });
    assert.equal(evalSyncDate(args, "XXX-2"), undefined);
  });
}

// Recorded GNU coreutils 9.7 date/1 output, through both command execution paths.
test("date accepts a single-digit numeric timezone", async () => {
  const args = ["-d", "1997-01-19 08:17:48 +0", "+%% %a %A %b %B"];
  const expected = "% Sun Sunday Jan January\n";
  assert.deepEqual(await run(args, createMemoryFuseFileSystem(), { LC_ALL: "C", TZ: "UTC0" }),
    { exitCode: 0, stdout: expected, stderr: "" });
  assert.equal(evalSyncDate(args, "UTC0"), expected);
});
