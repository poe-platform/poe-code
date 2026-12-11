import { recordedNative } from "../helpers/recorded-native.js";
import { readFuseFile, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";

import { escapeBytes } from "../../src/commands/internal.js";
import { CommandRegistry, createCommandArguments, toByteSource } from "../../src/contracts/index.js";
import { shellValueFromBytes, type ShellValue } from "../../src/contracts/value.js";
import { Shell, ShellLimitError, cloudflareWorkerLimits } from "../../src/shell/index.js";
import { formatPrintf, printfCommand } from "../../src/commands/basic.js";
import { registerYieldCheckpoint } from "../../src/contracts/yield.js";
import { createStandardCommands, standardCommands } from "../../src/commands/index.js";
import { fixture, run } from "./helpers.js";

for (const raw of [false, true]) {
  for (const [name, format] of [
    ["flags", "%" + "0".repeat(8192) + "!"],
    ["width", "%1" + "0".repeat(8192) + "!"],
    ["precision", "%." + "0".repeat(8192) + "!"],
  ] as const) test(`printf checks a low CPU allowance while scanning malformed ${raw ? "byte" : "text"} ${name}`, async () => {
    const controller = new AbortController();
    const expired = new ShellLimitError("maxCpuMs");
    let checkpoints = 0, writes = 0;
    registerYieldCheckpoint(controller.signal, () => {
      // Deterministic CPU accounting: four 8 ms slices exhaust a 30 ms allowance.
      if (++checkpoints * 8 <= 30) return;
      controller.abort(expired);
      throw expired;
    });
    const argumentValues = createCommandArguments([raw ? shellValueFromBytes(Buffer.from(format)) : format]);
    await assert.rejects(formatPrintf({
      command: "printf", args: argumentValues.args, argumentValues,
      cwd: "/", env: {}, fs: (await fixture()), signal: controller.signal,
      stdin: toByteSource(""), stdout: { async write() { writes++; } }, stderr: { async write() { writes++; } },
    }), error => error === expired);
    assert.equal(checkpoints, 4);
    assert.equal(writes, 0);
  });
}

for (const assignment of [false, true]) test(`Worker printf${assignment ? " -v" : ""} yields during malformed formats under a 30 ms CPU limit`, async t => {
  let now = 0, writes = 0;
  t.mock.method(performance, "now", () => now);
  const shell = new Shell({ fs: (await fixture()), limits: { ...cloudflareWorkerLimits, maxCpuMs: 30 } });
  shell.register(printfCommand);
  let advance: ReturnType<typeof setImmediate> | undefined;
  shell.use(async (_context, next) => {
    advance = setImmediate(() => { now = 31; });
    return next();
  });
  t.after(async () => { clearImmediate(advance); await shell.dispose(); });
  const sink = { async write() { writes++; } };
  await assert.rejects(shell.exec(`printf ${assignment ? "-v value " : ""}"$FORMAT"`, {
    env: { FORMAT: "%" + "0".repeat(8192) + "!" }, stdout: sink, stderr: sink,
  }), error => error instanceof ShellLimitError && error.limit === "maxCpuMs");
  assert.equal(writes, 0);
});

test("printf accepts long directives and literals while bounding malformed diagnostics", async () => {
  const formerMaximum = 16 * 1024;
  for (const raw of [false, true]) {
    const execute = (format: string) => runByteArguments("printf", [raw ? shellValueFromBytes(Buffer.from(format)) : format, "x"]);
    for (const length of [formerMaximum, formerMaximum + 1]) {
      const valid = await execute("%" + "0".repeat(length - 2) + "s");
      assert.equal(valid.exitCode, 0);
      assert.equal(valid.stdout.toString(), "x");
      assert.equal(valid.stderr.length, 0);
    }
    const invalid = await execute("%" + "0".repeat(8192) + "!");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout.length, 0);
    assert.match(invalid.stderr.toString(), /invalid format/);
    assert.ok(invalid.stderr.length < 256);
    const literal = "x".repeat(formerMaximum + 1);
    const long = await execute(literal + "%s");
    assert.equal(long.exitCode, 0);
    assert.equal(long.stdout.toString(), literal + "x");
  }
});

test("printf scans directive grammar consistently for text and opaque byte formats", async () => {
  for (const [format, operands] of [
    ["%0005d|%.d|%.s", ["7", "0", "text"]],
    ["%hhhd|%llld|%jzd", ["7", "8", "9"]],
    ["%#.*hx|%jd|%zu|%td|%hhd|%llX", ["4", "15", "17", "18", "-19", "20", "255"]],
    ["[% +0-6.2Lf]|%000*.*s|%s", ["1.5", "-5", "2", "abc", "tail"]],
  ] as const) {
    const native = recordedNative(import.meta.url, 0, "bash", ["--noprofile", "--norc", "-c", 'printf -- "$@"', "printf", format, ...operands], {
      env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, timeout: 2000,
    });
    assert.ifError(native.error);
    assert.equal(native.signal, null);
    assert.equal(native.status, 0);
    for (const raw of [false, true]) {
      const result = await runByteArguments("printf", [raw ? shellValueFromBytes(Buffer.from(format)) : format, ...operands]);
      assert.equal(result.exitCode, native.status);
      assert.deepEqual(result.stdout, native.stdout);
      assert.deepEqual(result.stderr, native.stderr);
    }
  }
  for (const format of ["%", "% ", "%8-2s", "%*3s", "%.**s", "%1.2.3s", "%Hs", "%.", "%..s", "%α"]) {
    for (const raw of [false, true]) {
      const result = await runByteArguments("printf", [raw ? shellValueFromBytes(Buffer.from(format)) : format]);
      assert.equal(result.exitCode, 1, format);
      assert.equal(result.stdout.length, 0, format);
      const diagnostic = ["%", "% ", "%."].includes(format) ? "missing format character" : "invalid format character";
      assert.ok(result.stderr.toString().includes(diagnostic), format);
    }
  }
});

for (const [specifier, operand, expected, diagnostic] of [
  ["d", "9223372036854775810", "9223372036854775807", "Numerical result out of range"],
  ["i", "-9223372036854775810", "-9223372036854775808", "Numerical result out of range"],
  ["u", "18446744073709551618", "18446744073709551615", "Numerical result out of range"],
  ["x", "18446744073709551618", "ffffffffffffffff", "Numerical result out of range"],
  ["d", "0x8000000000000002", "9223372036854775807", "Numerical result out of range"],
  ["d", "17tail", "17", "value not completely converted"],
  ["i", "17.25", "17", "value not completely converted"],
  ["d", "071tail", "57", "value not completely converted"],
  ["d", "-0x2tail", "-2", "value not completely converted"],
  ["d", "09", "0", "value not completely converted"],
  ["d", "0b", "0", "value not completely converted"],
  ["d", "0B2", "0", "value not completely converted"],
  ["d", "-0b112", "-3", "value not completely converted"],
  ["u", `0b1${"0".repeat(64)}`, "18446744073709551615", "Numerical result out of range"],
  ["d", `0b1${"0".repeat(63)}`, "9223372036854775807", "Numerical result out of range"],
  ["d", "17 ", "17", "value not completely converted"],
  ["d", "OwnedWord", "0", "invalid number"],
  ["u", "-18446744073709551616", "18446744073709551615", "Numerical result out of range"],
  ["d", "9".repeat(10000), "9223372036854775807", "Numerical result out of range"],
] as const) test(`printf integer conversion ${specifier} ${operand.slice(0, 30)}`, async () => {
  const result = await run("printf", [`%${specifier}|`, operand, "2"]);
  assert.equal(result.stdout, `${expected}|2|`);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, `printf: '${operand}': ${diagnostic}\n`);
});

test("printf reads binary integers through Shell.exec while retaining other numeric parsers", async () => {
  const shell = new Shell({ fs: (await fixture()), commands: new CommandRegistry(createStandardCommands()) });
  try {
    for (const [script, stdout, exitCode] of [
      ["printf '(%d)' '0b10'", "(2)", 0],
      ["printf '%d' '0B101'", "5", 0],
      ["printf '%d' '-0b11'", "-3", 0],
      ["printf '%u|%i|%o|%x|%X' +0b11 -0B11 0b1010 0b1111 0B1111", "3|-3|12|f|F", 0],
      ["printf '%.*s' '0b10' abcde", "ab", 0],
      ["printf '%*.*s' '-0B101' '+0b10' abcde", "ab   ", 0],
      ["printf '%d|%d|%.*s' '0x10' '010' 2 abcde", "16|8|ab", 0],
      ["printf '%g' '0b10'", "0", 1],
    ] as const) {
      const result = await shell.exec(script, { env: { LC_ALL: "C", TZ: "UTC" } });
      assert.equal(result.stdout, stdout, script);
      assert.equal(result.exitCode, exitCode, script);
      assert.equal(result.stderr, exitCode ? "printf: '0b10': invalid number\n" : "", script);
    }
  } finally { await shell.dispose(); }
});

test("printf preserves exact integer boundaries and C-style bases", async () => {
  for (const [specifier, operand, expected] of [
    ["d", "9223372036854775807", "9223372036854775807"],
    ["i", "-9223372036854775808", "-9223372036854775808"],
    ["u", "18446744073709551615", "18446744073709551615"],
    ["X", "0xffffffffffffffff", "FFFFFFFFFFFFFFFF"],
    ["o", "-1", "1777777777777777777777"],
    ["u", "-18446744073709551615", "1"],
    ["d", "  +071", "57"],
    ["d", "-0x2", "-2"],
    ["d", `0b${"1".repeat(63)}`, "9223372036854775807"],
    ["i", `-0B1${"0".repeat(63)}`, "-9223372036854775808"],
    ["u", `0b${"1".repeat(64)}`, "18446744073709551615"],
  ]) {
    const result = await run("printf", [`%${specifier}`, operand!]);
    assert.equal(result.stdout, expected);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
  }
});

test("printf integer errors preserve shell status and pipeline output", async () => {
  const shell = new Shell({ fs: (await fixture()), commands: new CommandRegistry(createStandardCommands()) });
  try {
    const script = "printf '%d|%u|%d' 17tail 18446744073709551618 -0x2tail; result=$?; printf '|STATUS:%s' \"$result\"; exit \"$result\"";
    const result = await shell.exec(script);
    assert.equal(result.stdout, "17|18446744073709551615|-2|STATUS:1");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr.split("\n").filter(Boolean).length, 3);
    const piped = await shell.exec("printf '%d' 17tail | cat");
    assert.equal(piped.stdout, "17");
    assert.equal(piped.exitCode, 0);
  } finally { await shell.dispose(); }
});


for (const [format, operand, expected] of [
  ["%.0f", "4.5", "4"], ["%.0f", "-4.5", "-4"],
  ["%.0f", "5.5", "6"], ["%.2f", "3.125", "3.12"],
  ["%.2e", "3.125", "3.12e+00"], ["%.3g", "3.125", "3.12"],
  ["%#.0f", "7", "7."], ["%#.0e", "7", "7.e+00"],
  ["%#.4g", "7", "7.000"], ["%.3G", "2000000", "2E+06"],
  ["%.3g", "0.00002", "2e-05"], ["%#.3g", "2000000", "2.00e+06"],
  ["%.3g", "999.5", "1e+03"], ["%.3g", "0.00009999", "0.0001"],
  ["%.0g", "7", "7"], ["%#.0g", "7", "7."],
  ["%.2f", "-0.001", "-0.00"], ["%+08.0f", "4.5", "+0000004"],
  ["%.2f", "1.25", "1.25"], ["%.2e", "125", "1.25e+02"],
  ["%.0f", "1e21", "1000000000000000000000"],
  ["%.6g", "5e-324", "5e-324"],
  ["%.2f", "2.675", "2.67"],
] as const) test(`printf decimal formatting ${format} ${operand}`, async () => {
  const result = await run("printf", [format, operand]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, expected);
});

test("printf decimal formats match native Bash through variables, pipes and virtual files", async () => {
  const script = "printf -v value '%.0f|%.0f|%.2f|%#.0f|%#.4g|%.3G|%.3g|%.2e|%#.0e|%.3g|%#.3g' 4.5 -4.5 3.125 7 7 2000000 0.00002 3.125 7 999.5 2000000; printf '%s' \"$value\" | cat";
  const native = recordedNative(import.meta.url, 1, "bash", ["--noprofile", "--norc", "-c", script], { env: { LC_ALL: "C" }, encoding: "utf8" });
  assert.equal(native.status, 0, native.stderr);
  const shell = new Shell({ fs: (await fixture()), commands: new CommandRegistry(createStandardCommands()) });
  try {
    const result = await shell.exec(script + " > /work/decimal; cat /work/decimal");
    assert.equal(result.exitCode, native.status);
    assert.equal(result.stderr, native.stderr);
    assert.equal(result.stdout, native.stdout);
  } finally { await shell.dispose(); }
});

for (const [format, negative, positive] of [
  ["%f", "-0.000000", "0.000000"],
  ["%e", "-0.000000e+00", "0.000000e+00"],
  ["%g", "-0", "0"],
  ["%+f", "-0.000000", "+0.000000"],
  ["% F", "-0.000000", " 0.000000"],
  ["%+E", "-0.000000E+00", "+0.000000E+00"],
  ["% G", "-0", " 0"],
  ["%+012.2f", "-00000000.00", "+00000000.00"],
  ["%-12.2f", "-0.00       ", "0.00        "],
] as const) test(`printf preserves floating negative zero with ${format}`, async () => {
  for (const operand of ["-0", "-0.00", "-0e0", "-0x0"]) {
    const result = await run("printf", [format, operand]);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, negative, operand);
  }
  for (const operand of ["0", "+0.00"]) {
    assert.equal((await run("printf", [format, operand])).stdout, positive, operand);
  }
});

for (const [specifier, zero] of [["d", "0"], ["i", "0"], ["u", "0"], ["o", "0"], ["x", "0"], ["X", "0"], ["f", "0.000000"], ["F", "0.000000"], ["e", "0.000000e+00"], ["E", "0.000000E+00"], ["g", "0"], ["G", "0"]]) {
  test(`printf %${specifier} distinguishes empty numeric operands from omitted defaults`, async () => {
    const format = `%${specifier}|%${specifier}`;
    for (const operands of [[], ["0"], ["0", "0"]]) {
      const result = await run("printf", [format, ...operands]);
      assert.equal(result.stdout, `${zero}|${zero}`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    }
    for (const operands of [[""], ["", "0"], ["0", ""], ["", ""]]) {
      const result = await run("printf", [format, ...operands]);
      assert.equal(result.stdout, `${zero}|${zero}`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "printf: '': invalid number\n".repeat(operands.filter(value => value === "").length));
    }
  });
}

test("printf empty numeric operands retain failure across repeated formats and shell status", async () => {
  const shell = new Shell({ fs: (await fixture()), commands: new CommandRegistry(createStandardCommands()) });
  try {
    const result = await shell.exec("printf '%d:%f|' '' 0 0 ''; result=$?; printf 'STATUS:%s' \"$result\"; exit \"$result\"");
    assert.equal(result.stdout, "0:0.000000|0:0.000000|STATUS:1");
    assert.equal(result.stderr, "printf: '': invalid number\n".repeat(2));
    assert.equal(result.exitCode, 1);
    for (const operands of [[], [""], ["", ""]]) {
      const strings = await run("printf", ["<%s>|<%b>", ...operands]);
      assert.equal(strings.stdout, "<>|<>");
      assert.equal(strings.stderr, "");
      assert.equal(strings.exitCode, 0);
    }
  } finally { await shell.dispose(); }
});

test("printf shell optimizations preserve empty numeric operand errors", async () => {
  const shell = new Shell({ fs: (await fixture()), commands: new CommandRegistry([printfCommand]) });
  try {
    for (const format of ["%d", "%i", "%u", "%o", "%x", "%X", "%.0d", "%05u"]) {
      const expected = await run("printf", [format, ""]);
      assert.equal(expected.exitCode, 1);
      assert.equal(expected.stderr, "printf: '': invalid number\n");
      for (const script of [
        'printf "$FORMAT" ""',
        'printf -v value "$FORMAT" ""; result=$?; printf %s "$value"; exit "$result"',
        'value=$(printf "$FORMAT" ""); result=$?; printf %s "$value"; exit "$result"',
      ]) {
        const result = await shell.exec(script, { env: { FORMAT: format } });
        assert.equal(result.exitCode, expected.exitCode, script + format);
        assert.equal(result.stdout, expected.stdout, script + format);
        assert.equal(result.stderr, expected.stderr, script + format);
      }
      const repeated = await shell.exec('for i in 1 2 3; do printf "$FORMAT" ""; done', { env: { FORMAT: format } });
      assert.equal(repeated.exitCode, 1);
      assert.equal(repeated.stdout, expected.stdout.repeat(3));
      assert.equal(repeated.stderr, expected.stderr.repeat(3));
      const omitted = await shell.exec('printf "$FORMAT"', { env: { FORMAT: format } });
      assert.equal(omitted.exitCode, 0);
      assert.equal(omitted.stderr, "");
    }
  } finally { await shell.dispose(); }
});

const nativeConsumerGoldens = [
  {
    "id": "printf-negative-zero-pipeline",
    "script": "printf '%f|%e|%g|%+f\\n' -0.00 -0.00 -0.00 -0.00 | cat",
    "stdoutHex": Buffer.from("-0.000000|-0.000000e+00|-0|-0.000000\n").toString("hex"),
    "stderrHex": "",
    "status": 0
  },
  {
    "id": "17-printf-raw-format",
    "script": "printf $'\\xff:%s:\\xfe\\n' '�'",
    "stdoutHex": "ff3aefbfbd3afe0a",
    "stderrHex": "",
    "status": 0
  },
  {
    "id": "18-printf-percent-s",
    "script": "printf '<%s>' $'\\xff' $'\\xfe' '�'; printf '\\n'",
    "stdoutHex": "3cff3e3cfe3e3cefbfbd3e0a",
    "stderrHex": "",
    "status": 0
  },
  {
    "id": "19-printf-percent-b",
    "script": "printf '<%b>' $'\\xff' '\\xff' '\\376' '�'; printf '\\n'",
    "stdoutHex": "3cff3e3cff3e3cfe3e3cefbfbd3e0a",
    "stderrHex": "",
    "status": 0
  },
  {
    "id": "20-printf-double-dash",
    "script": "printf -- '-%s-\\n' $'\\xff'",
    "stdoutHex": "2dff2d0a",
    "stderrHex": "",
    "status": 0
  },
  {
    "id": "21-printf-repeat-and-missing",
    "script": "printf '%s:%s|' $'\\xff' $'\\xfe' '�'; printf '\\n'",
    "stdoutHex": "ff3afe7cefbfbd3a7c0a",
    "stderrHex": "",
    "status": 0
  },
  {
    "id": "22-printf-missing-conversions",
    "script": "printf '<%s>|<%b>|<%d>|<%.2s>\\n'",
    "stdoutHex": "3c3e7c3c3e7c3c303e7c3c3e0a",
    "stderrHex": "",
    "status": 0
  },
  {
    "id": "23-printf-byte-precision",
    "script": "printf '<%.1s><%.2s><%.3s>\\n' '�' '�' '�'",
    "stdoutHex": "3cef3e3cefbf3e3cefbfbd3e0a",
    "stderrHex": "",
    "status": 0
  },
  {
    "id": "24-printf-byte-width",
    "script": "printf '<%3s><%-3s><%3.1s><%3.2s>\\n' $'\\xff' $'\\xfe' '�' '�'",
    "stdoutHex": "3c2020ff3e3cfe20203e3c2020ef3e3c20efbf3e0a",
    "stderrHex": "",
    "status": 0
  },
  {
    "id": "25-printf-b-stop",
    "script": "printf 'A%bZ' $'\\xff\\\\c\\xfe'; printf '|done\\n'",
    "stdoutHex": "41ff7c646f6e650a",
    "stderrHex": "",
    "status": 0
  },
  {
    "id": "26-echo-raw",
    "script": "echo $'\\xff' $'\\xfe' '�'",
    "stdoutHex": "ff20fe20efbfbd0a",
    "stderrHex": "",
    "status": 0
  },
  {
    "id": "27-echo-escapes-no-newline",
    "script": "echo -ne '\\xff\\0\\376'; printf '|end\\n'",
    "stdoutHex": "ff005c3337367c656e640a",
    "stderrHex": "",
    "status": 0
  },
  {
    "id": "28-command-builtin-forwarding",
    "script": "command printf '%s|' $'\\xff'; builtin printf '%s|' $'\\xfe'; command echo '�'; builtin echo $'\\xff'",
    "stdoutHex": "ff7cfe7cefbfbd0aff0a",
    "stderrHex": "",
    "status": 0
  }
];

for (const entry of nativeConsumerGoldens) test(`fixed Bash byte golden: ${entry.id}`, async () => {
  const shell = new Shell({ fs: (await fixture()), commands: new CommandRegistry(createStandardCommands()), env: { LC_ALL: "C", LANG: "C" } });
  try {
    const result = await shell.exec(entry.script);
    assert.equal(result.exitCode, entry.status);
    assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), entry.stdoutHex);
    assert.equal(Buffer.from(result.stderrBytes).toString("hex"), entry.stderrHex);
  } finally { await shell.dispose(); }
});


async function runByteArguments(command: string, values: readonly ShellValue[]) {
  const argumentValues = createCommandArguments(values);
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const result = await createStandardCommands().find(entry => entry.name === command)!.execute({
    command, args: argumentValues.args, argumentValues, cwd: "/work", env: {}, fs: (await fixture()),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) };
}

for (const command of ["printf", "echo"]) {
  test(`basic byte ${command} awaits backpressure and retains its input snapshot`, async () => {
    const input = Uint8Array.of(255);
    const raw = shellValueFromBytes(input);
    const argumentValues = createCommandArguments(command === "printf" ? ["%s!", raw] : [raw]);
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    const written: Uint8Array[] = [];
    let settled = false;
    const running = Promise.resolve(createStandardCommands().find(entry => entry.name === command)!.execute({
      command, args: argumentValues.args, argumentValues, cwd: "/work", env: {}, fs: (await fixture()),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { enter(); await released; written.push(new Uint8Array(bytes)); } },
      stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    })).finally(() => { settled = true; });
    try {
      await entered;
      input.fill(0);
      await Promise.resolve();
      assert.equal(settled, false);
      assert.equal(written.length, 0);
    } finally { release(); }
    assert.equal((await running).exitCode, 0);
    assert.deepEqual(Array.from(Buffer.concat(written)), command === "printf" ? [255, 33] : [255, 10]);
  });

  for (const reason of [false, 0, null]) test(`basic byte ${command} preserves cancellation ${String(reason)} during output`, async () => {
    const controller = new AbortController();
    const raw = shellValueFromBytes(Uint8Array.of(255));
    const argumentValues = createCommandArguments(command === "printf" ? ["%s!", raw] : [raw]);
    let writes = 0;
    const context = {
      command, args: argumentValues.args, argumentValues, cwd: "/work", env: {}, fs: (await fixture()),
      signal: controller.signal, stdin: toByteSource(""),
      stdout: { async write() { writes++; controller.abort(reason); throw reason; } },
      stderr: { async write() { assert.fail("cancellation must not become a diagnostic"); } },
    };
    await assert.rejects(async () => createStandardCommands().find(entry => entry.name === command)!.execute(context), error => error === reason);
    assert.equal(writes, 1);
  });
}

test("printf percent-b accepts bare octal while echo retains its zero prefix requirement", async () => {
  assert.deepEqual(Array.from((await runByteArguments("printf", ["%b", "\\376"])).stdout), [254]);
  assert.deepEqual(Array.from((await runByteArguments("printf", ["%b", shellValueFromBytes(Uint8Array.of(92, 51, 55, 54))])).stdout), [254]);
  assert.deepEqual(Array.from((await runByteArguments("echo", ["-ne", "\\376"])).stdout), [92, 51, 55, 54]);
});

for (const entry of [
  { name: "opaque percent-s", command: "printf", values: ["%s", [255]], expected: [255] },
  { name: "delimiter and repeated equal text", command: "printf", values: ["--", "-%s", [255], [254]], expected: [45, 255, 45, 254] },
  { name: "missing repeated operand", command: "printf", values: ["%s:%s", [255]], expected: [255, 58] },
  { name: "raw format literals", command: "printf", values: [[255, 37, 115, 254], [128]], expected: [255, 128, 254] },
  { name: "left byte padding and precision", command: "printf", values: ["%-4.2s", [255, 254, 65]], expected: [255, 254, 32, 32] },
  { name: "right byte padding and zero precision", command: "printf", values: ["%4.0s", [255]], expected: [32, 32, 32, 32] },
  { name: "precision can cut UTF-8 bytes", command: "printf", values: ["%.1s", [226, 130, 172]], expected: [226] },
  { name: "escaped percent consumes no operand", command: "printf", values: ["%%:%s", [255], [254]], expected: [37, 58, 255, 37, 58, 254] },
  { name: "raw percent-b and stop", command: "printf", values: ["%bafter", [255, 92, 48, 51, 55, 54, 92, 99, 65]], expected: [255, 254] },
  { name: "echo joins opaque operands", command: "echo", values: ["-n", [255], [254]], expected: [255, 32, 254] },
  { name: "echo escape and separator", command: "echo", values: ["-e", [255, 92, 116], [254]], expected: [255, 9, 32, 254, 10] },
]) test(`basic byte arguments preserve ${entry.name}`, async () => {
  const values = entry.values.map(value => typeof value === "string" ? value : shellValueFromBytes(Uint8Array.from(value)));
  const result = await runByteArguments(entry.command, values);
  assert.equal(result.exitCode, 0, result.stderr.toString());
  assert.deepEqual(Array.from(result.stdout), entry.expected);
});

for (const entry of [
  { name: "invalid octets surrounding an ASCII escape", source: [255, 92, 110, 195, 40], expected: [255, 10, 195, 40], zeroOctal: false, stop: false },
  { name: "unknown escaped octet", source: [92, 255], expected: [92, 255], zeroOctal: false, stop: false },
  { name: "zero-prefixed octal and stop", source: [255, 92, 48, 51, 55, 55, 92, 48, 92, 99, 97], expected: [255, 255, 0], zeroOctal: true, stop: true },
  { name: "format octal and hexadecimal", source: [92, 51, 55, 55, 92, 120, 48, 48, 65], expected: [255, 0, 65], zeroOctal: false, stop: false },
  { name: "UTF-8 octets after unknown escape", source: [92, 240, 159, 146, 169], expected: [92, 240, 159, 146, 169], zeroOctal: false, stop: false },
]) test(`byte escape parsing preserves ${entry.name}`, () => {
  const input = Uint8Array.from(entry.source);
  const escaped = escapeBytes(input, entry.zeroOctal);
  assert.deepEqual(Array.from(escaped.bytes), entry.expected);
  assert.equal(escaped.stop, entry.stop);
  input.fill(42);
  assert.deepEqual(Array.from(escaped.bytes), entry.expected);
});

test("byte escape parsing respects view offsets and returns owned output", () => {
  const backing = Uint8Array.of(11, 255, 92, 116, 128, 12);
  const escaped = escapeBytes(backing.subarray(1, 5));
  assert.deepEqual(Array.from(escaped.bytes), [255, 9, 128]);
  escaped.bytes.fill(1);
  assert.deepEqual(Array.from(backing), [11, 255, 92, 116, 128, 12]);
});

test("string escape parsing preserves unknown supplementary characters like byte input", () => {
  for (const glyph of ["\u{10000}", "🐳", "💩", "𝄞", "\u{20000}", "\u{10ffff}"]) {
    const source = "\\" + glyph + "\\nTAIL";
    const expected = Buffer.from("\\" + glyph + "\nTAIL");
    assert.deepEqual(Buffer.from(escapeBytes(source).bytes), expected);
    assert.deepEqual(Buffer.from(escapeBytes(Buffer.from(source)).bytes), expected);
  }
});

test("echo preserves supplementary unknown escapes through text, byte, and shell routes", async () => {
  for (const glyph of ["\u{10000}", "🐳", "💩", "𝄞", "\u{20000}", "\u{10ffff}"]) {
    const operand = "prefix\\" + glyph + "\\tTAIL";
    const expected = Buffer.from("prefix\\" + glyph + "\tTAIL");
    for (const raw of [false, true]) {
      const result = await runByteArguments("echo", ["-ne", raw ? shellValueFromBytes(Buffer.from(operand)) : operand]);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr.length, 0);
      assert.deepEqual(result.stdout, expected);
    }
    const shell = new Shell({ fs: (await fixture()), commands: new CommandRegistry(createStandardCommands()) });
    try {
      for (const script of ['echo -ne "$VALUE"', 'result=$(echo -ne "$VALUE"); printf %s "$result"', 'echo -ne "$VALUE" > /work/bytes; cat /work/bytes']) {
        const result = await shell.exec(script, { env: { VALUE: operand } });
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.deepEqual(Buffer.from(result.stdoutBytes), expected);
      }
    } finally { await shell.dispose(); }
  }
});
test("standard plugin exports real handlers and detects collisions before registration", async () => {
  assert(createStandardCommands().some(command => command.name === "printf"));
  const commands = new CommandRegistry([{ name: "echo", execute: () => ({ exitCode: 9 }) }]);
  const host = { commands, use() {}, registerFileSystem() {} };
  assert.throws(() => standardCommands().setup(host), /already registered/u);
  assert.equal(commands.list().length, 1);
  await standardCommands({ replace: true }).setup(host);
  assert(commands.has("printf"));
});

test("echo handles option groups, literal unknown options, escapes and stop", async () => {
  assert.equal((await run("echo", ["-n", "one", "two"])).stdout, "one two");
  assert.equal((await run("echo", ["--", "-x"])).stdout, "-- -x\n");
  assert.equal((await run("echo", ["-e", "one\\ttwo\\cignored"])).stdout, "one\ttwo");
  assert.deepEqual((await run("echo", ["-ne", "\\0377"])).stdoutBytes, Buffer.from([255]));
  assert.equal((await run("echo", ["-eE", "\\n"])).stdout, "\\n\n");
});

test("printf repeats formats, defaults missing fields, and preserves empty strings", async () => {
  assert.equal((await run("printf", ["<%s>:%d\n", "one", "2", ""])).stdout, "<one>:2\n<>:0\n");
  assert.equal((await run("printf", ["literal %%\n", "unused"])).stdout, "literal %\n");
  assert.equal((await run("printf", ["%s", "no newline"])).stdout, "no newline");
  assert.equal((await run("printf", ["--", "-%s", "literal"])).stdout, "-literal");
});

for (const entry of [
  { escape: "\\u0043\\n", utf8: "430a", ascii: "430a" },
  { escape: "\\u43Z\\U00000044", utf8: "435a44", ascii: "435a44" },
  { escape: "\\u0000", utf8: "00", ascii: "00" },
  { escape: "\\u20ac\\U0001F600", utf8: "e282acf09f9880", ascii: "5c75323041435c553030303146363030" },
  { escape: "\\uD800\\U00110000", utf8: "eda080f4908080", ascii: "5c75443830305c553030313130303030" },
  { escape: "\\U000000A0", utf8: "c2a0", ascii: "5c7530304130" },
  { escape: "\\U1F600", utf8: "f09f9880", ascii: "5c553030303146363030" },
  { escape: "\\U7fffffff", utf8: "fdbfbfbfbfbf", ascii: "5c553746464646464646" },
  { escape: "\\U80000000", utf8: "", ascii: "" },
  { escape: "\\u00431", utf8: "4331", ascii: "4331" },
  { escape: "\\\\u0043", utf8: "5c7530303433", ascii: "5c7530303433" },
  { escape: "\\UFFFFFFFF", utf8: "", ascii: "" },
]) for (const locale of ["C", "C.UTF-8"]) for (const conversion of ["format", "%b"]) {
  test(`printf Unicode ${entry.escape} in ${conversion} under ${locale}`, async () => {
    const result = await run("printf", conversion === "format" ? [entry.escape] : ["%b", entry.escape], { env: { LC_ALL: locale } });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdoutBytes.toString("hex"), locale === "C" ? entry.ascii : entry.utf8);
  });
}

for (const env of [
  { LC_ALL: "C", LC_CTYPE: "C.UTF-8", LANG: "C.UTF-8" },
  { LC_ALL: "", LC_CTYPE: "POSIX", LANG: "C.UTF-8" },
  { LANG: "C" },
]) test(`printf Unicode honors locale precedence ${JSON.stringify(env)}`, async () => {
  assert.equal((await run("printf", ["\\Ue9"], { env })).stdout, "\\u00E9");
});

test("printf Unicode percent-b applies byte width, precision, and stop", async () => {
  assert.equal((await run("printf", ["%4.1b", "\\u00e9"])).stdoutBytes.toString("hex"), "202020c3");
  assert.equal((await run("printf", ["%bignored", "\\u0043\\c\\u"])).stdout, "C");
});

test("printf Unicode escapes retain opaque format and operand bytes", async () => {
  const escape = Buffer.from("\\u0043\\U0001F600");
  for (const values of [
    [shellValueFromBytes(Buffer.concat([Buffer.from([255]), escape, Buffer.from([254])]))],
    ["%b", shellValueFromBytes(Buffer.concat([Buffer.from([255]), escape, Buffer.from([254])]))],
  ]) {
    const result = await runByteArguments("printf", values);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr.length, 0);
    assert.equal(result.stdout.toString("hex"), "ff43f09f9880fe");
  }
});

test("printf reports missing Unicode digits while retaining literal bytes and status", async () => {
  for (const args of [["\\uZZ\\U"], ["%b", "\\uZZ\\U"]]) {
    const result = await run("printf", args);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "\\uZZ\\U");
    assert.equal(result.stderr, "printf: missing unicode digit for \\u\nprintf: missing unicode digit for \\U\n");
  }
});

test("shell printf Unicode flows through variables, pipes, and virtual files", async () => {
  const fs = await fixture();
  const shell = new Shell({ fs: fs, commands: new CommandRegistry(createStandardCommands()), env: { LC_ALL: "C.UTF-8" } });
  try {
    const result = await shell.exec("printf -v value '\\u0043\\U0001F600'; printf '%s' \"$value\" | cat > /work/unicode; cat /work/unicode");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), "43f09f9880");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/unicode")).toString("hex"), "43f09f9880");
  } finally { await shell.dispose(); }
});

test("printf formats common numbers, padding, precision, and byte escapes", async () => {
  assert.equal((await run("printf", ["%05d|%-5.3s|%#x|%.2f|%o\n", "-3", "abcdef", "15", "1.25", "8"])).stdout, "-0003|abc  |0xf|1.25|10\n");
  assert.deepEqual((await run("printf", ["%b", "\\0377\\0\\n"])).stdoutBytes, Buffer.from([255, 0, 10]));
  assert.equal((await run("printf", ["%bafter", "before\\cignored"])).stdout, "before");
  assert.equal((await run("printf", ["%d", "010"])).stdout, "8");
  assert.equal((await run("printf", ["%d", "9007199254740993"])).stdout, "9007199254740993");
  assert.deepEqual((await run("printf", ["%.1s", "é"])).stdoutBytes, Buffer.from([195]));
  assert.equal((await run("printf", ["%4b", "x"])).stdout, "   x");
  const invalid = await run("printf", ["%d", "oops"]);
  assert.equal(invalid.exitCode, 1);
  assert.match(invalid.stderr, /invalid number/u);
  assert.equal((await run("printf", ["%99999999s", "x"])).exitCode, 1);
  assert.equal((await run("printf", ["%j", "x"])).exitCode, 1);
});

test("pwd logical and physical paths stay inside virtual filesystem", async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, "/work", "/alias");
  assert.equal((await run("pwd", [], { fs: fs, cwd: "/alias" })).stdout, "/alias\n");
  assert.equal((await run("pwd", ["-P"], { fs: fs, cwd: "/alias" })).stdout, "/work\n");
  assert.equal((await run("pwd", ["unexpected"])).stdout, "/work\n");
});

test("pwd options use the last mode and stop at operands or --", async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, "/work", "/alias");
  for (const [args, expected] of [
    [["-LP"], "/work"], [["-PL"], "/alias"],
    [["-P", "-L"], "/alias"], [["-L", "-P"], "/work"],
    [["-PLP"], "/work"], [["--"], "/alias"],
    [["-P", "--", "-L"], "/work"], [["ignored", "-P"], "/alias"],
  ] as const) {
    const result = await run("pwd", [...args], { fs: fs, cwd: "/alias" });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${expected}\n`);
    const shell = new Shell({ fs: fs, cwd: "/alias", commands: new CommandRegistry(createStandardCommands()) });
    try {
      const builtin = await shell.exec(`pwd ${args.join(" ")}`);
      assert.equal(builtin.exitCode, 0);
      assert.equal(builtin.stdout, `${expected}\n`);
    } finally { await shell.dispose(); }
  }
  assert.equal((await run("pwd", ["-PX"])).exitCode, 2);
});

test("dirname strips the slash run before the final component", async () => {
  const result = await run("dirname", ["/a//b", "a//b", "/a///b/", "//a", "///a", "//a//b", "a//b//c"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "/a\na\n/a\n/\n/\n//a\na//b\n");
});

test("path commands accept GNU long-option prefixes without changing operand handling", async () => {
  for (const name of ["suffix", "multiple", "zero"]) {
    for (let length = 1; length <= name.length; length++) {
      const option = `--${name.slice(0, length)}`;
      const cases = name === "suffix"
        ? [[`${option}=a`, "dir/pasta", "dir/jazz"], [option, "a", "dir/pasta", "dir/jazz"]]
        : name === "multiple" ? [[option, "dir/pasta", "dir/jazz"]] : [[option, "dir/pasta"]];
      for (const args of cases) {
        const result = await run("basename", args);
        assert.equal(result.exitCode, 0, JSON.stringify(args));
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, name === "suffix" ? "past\njazz\n" : name === "multiple" ? "pasta\njazz\n" : "pasta\0");
      }
      if (name === "zero") {
        const result = await run("dirname", [option, "a/b"]);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "a\0");
      }
      assert.equal((await run("basename", ["--", option])).stdout, `${option}\n`);
      assert.equal((await run("dirname", ["--", option])).stdout, ".\n");
    }
  }
  for (const [command, args] of [
    ["basename", ["--suf"]], ["basename", ["--mul=yes", "a"]],
    ["basename", ["--suffixes=a", "a"]], ["dirname", ["--ze=yes", "a/b"]],
    ["dirname", ["--zeros", "a/b"]],
  ] as const) {
    const result = await run(command, args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  }
});

test("basename and dirname handle roots, suffixes, multiple names and zero output", async () => {
  assert.equal((await run("basename", ["/a/name.txt/", ".txt"])).stdout, "name\n");
  assert.equal((await run("basename", ["-s", ".txt", "a.txt", "b.txt"])).stdout, "a\nb\n");
  assert.equal((await run("basename", ["///"])).stdout, "/\n");
  assert.equal((await run("basename", ["same", "same"])).stdout, "same\n");
  assert.equal((await run("dirname", ["-z", "/a/b///", "name", "/"])).stdout, "/a\0.\0/\0");
});

test("printf applies q precision to quoted output before width padding", async () => {
  // Bash printf.tests exercises %10.8q and %*.*q; include a truncation
  // boundary inside an escape so truncating the operand cannot pass.
  for (const [format, operands, expected] of [
    ["[%10.2q]|[%.0q]", ["abc def", "abc"], "[        ab]|[]"],
    ["[%.2q]|[%.4q]", ["a b", "a b"], "[a\\]|[a\\ b]"],
    ["[%-6.2q]", ["a b"], "[a\\    ]"],
    ["[%*.*q]", ["6", "2", "a b"], "[    a\\]"],
    ["[%.1q]|[%.0q]", ["", ""], "[']|[]"],
  ] as const) {
    for (const raw of [false, true]) {
      const result = await runByteArguments("printf", [format, ...operands.map(operand => raw ? shellValueFromBytes(Buffer.from(operand)) : operand)]);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr.length, 0);
      assert.equal(result.stdout.toString(), expected);
    }
    const shell = new Shell({ fs: (await fixture()), commands: new CommandRegistry([printfCommand]) });
    try {
      const env = Object.fromEntries(operands.map((operand, index) => [`ARG${index}`, operand]));
      const result = await shell.exec('printf -- "$FORMAT" ' + operands.map((_, index) => `"$ARG${index}"`).join(" "), { env: { ...env, FORMAT: format } });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
    } finally { await shell.dispose(); }
  }
});

test("printf q follows Bash punctuation and contextual hash and tilde quoting", async () => {
  // Upstream sh_backslash_quote with printf's flags=3: quote shell syntax,
  // a leading hash, and tildes at the start or after assignment separators.
  for (const [operand, expected] of [
    ["path:one+two=x@y%z", "path:one+two=x@y%z"],
    ["#comment", "\\#comment"], ["a#b", "a#b"],
    ["~", "\\~"], ["a~b", "a~b"], ["x=~", "x=\\~"], ["x:~", "x:\\~"],
    ["a,b^c", "a\\,b\\^c"], ["[]{}", "\\[\\]\\{\\}"],
  ] as const) {
    for (const raw of [false, true]) {
      const result = await runByteArguments("printf", ["%q", raw ? shellValueFromBytes(Buffer.from(operand)) : operand]);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr.length, 0);
      assert.equal(result.stdout.toString(), expected);
    }
    const shell = new Shell({ fs: (await fixture()), commands: new CommandRegistry([printfCommand]) });
    try {
      const result = await shell.exec('quoted=$(printf %q "$VALUE"); eval "set -- $quoted"; printf "%s:%s" "$#" "$1"', { env: { VALUE: operand } });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "1:" + operand);
    } finally { await shell.dispose(); }
  }
});

test("path utilities retain upstream slash and suffix boundary behavior", async () => {
  // Semantic cases reviewed against GNU coreutils tests/misc/{basename,dirname}.pl
  // (2026-09-30), then independently checked with GNU coreutils 9.12.
  // This virtual POSIX profile treats a double-slash root as a single slash.
  for (const [path, suffix, expected] of [
    ["", "", ""], ["/", "/", "/"], ["//", "//", "/"],
    ["///a///", "", "a"], ["aa", "a", "a"], ["a-a", "-a", "a"],
    ["fs", "fs", "fs"], ["fs/", "s", "f"], ["fs/", "s/", "fs"],
    ["dir/file.suf", ".suf", "file"], ["fs", "x", "fs"],
    ["d/q name", "", "q name"],
  ]) {
    for (const prefix of [[], ["-z"]]) {
      const result = await run("basename", [...prefix, "--", path!, suffix!]);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected + (prefix.length ? "\0" : "\n"));
    }
  }
  for (const [path, expected] of [
    ["", "."], ["f", "."], ["d/f//", "d"], ["/d/f//", "/d"],
    ["//", "/"], ["//a//", "/"], ["///a///", "/"],
    ["///a///b", "///a"], ["///a//b/", "///a"], ["q name/f", "q name"],
  ]) {
    for (const prefix of [[], ["--zero"]]) {
      const result = await run("dirname", [...prefix, "--", path!]);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected + (prefix.length ? "\0" : "\n"));
    }
  }
  for (const option of ["-za", "-az", "--zero"]) {
    const result = await run("basename", [option, "-s", "a", "aa", "ba", "ab"]);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "a\0b\0ab\0");
  }
});

test("path utilities preserve opaque bytes and compare suffix byte identity", async () => {
  const raw = (...bytes: number[]) => shellValueFromBytes(Uint8Array.from(bytes));
  for (const [command, args, expected] of [
    ["basename", [raw(47, 97, 255, 47, 98, 254)], [98, 254, 10]],
    ["dirname", [raw(47, 97, 255, 47, 98, 254)], [47, 97, 255, 10]],
    ["basename", [raw(98, 254), raw(255)], [98, 254, 10]],
    ["basename", ["-s", raw(255), raw(98, 254)], [98, 254, 10]],
    ["basename", [raw(45, 115, 255), raw(98, 254)], [98, 254, 10]],
    ["basename", [raw(45, 45, 115, 117, 102, 102, 105, 120, 61, 255), raw(98, 254)], [98, 254, 10]],
    ["basename", ["-s", raw(254), raw(98, 254)], [98, 10]],
    ["basename", [raw(45, 45, 115, 117, 102, 61, 254), raw(98, 254)], [98, 10]],
    ["basename", ["-az", raw(98, 255), raw(98, 254)], [98, 255, 0, 98, 254, 0]],
    ["dirname", ["-z", raw(97, 255, 47, 98), raw(97, 254, 47, 98)], [97, 255, 0, 97, 254, 0]],
  ] as const) {
    const result = await runByteArguments(command, args);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr.length, 0);
    assert.deepEqual(result.stdout, Buffer.from(expected));
  }
  const shell = new Shell({ fs: (await fixture()), commands: new CommandRegistry(createStandardCommands()) });
  try {
    for (const [script, expected] of [
      ["path=$(printf '%b' '/a\\377/b\\376'); basename \"$path\"", [98, 254, 10]],
      ["path=$(printf '%b' '/a\\377/b\\376'); dirname \"$path\"", [47, 97, 255, 10]],
      ["suffix=$(printf '%b' '\\377'); path=$(printf '%b' 'b\\376'); basename -s \"$suffix\" \"$path\"", [98, 254, 10]],
    ] as const) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.stdoutBytes, Uint8Array.from(expected));
    }
  } finally { await shell.dispose(); }
});

for (const command of ["basename", "dirname"]) {
  test(`${command} awaits each output and observes cancellation between operands`, async () => {
    for (const cancel of [false, true]) {
      const controller = new AbortController();
      const reason = new Error("cancelled after first operand");
      let enter!: () => void, release!: () => void;
      const entered = new Promise<void>(resolve => { enter = resolve; });
      const pending = new Promise<void>(resolve => { release = resolve; });
      const chunks: Uint8Array[] = [];
      const args = command === "basename" ? ["-a", "a/first", "b/second"] : ["first/a", "second/b"];
      const execution = Promise.resolve(createStandardCommands().find(entry => entry.name === command)!.execute({
        command, args, cwd: "/work", env: {}, fs: (await fixture()), signal: controller.signal,
        stdin: toByteSource(""),
        stdout: { async write(chunk) {
          chunks.push(chunk.slice());
          if (chunks.length === 1) { enter(); await pending; }
        } },
        stderr: { async write() { assert.fail("unexpected diagnostic"); } },
      }));
      await entered;
      assert.equal(chunks.length, 1);
      assert.equal(Buffer.from(chunks[0]!).toString(), "first\n");
      if (cancel) controller.abort(reason);
      release();
      if (cancel) {
        await assert.rejects(execution, error => error === reason);
        assert.equal(chunks.length, 1);
      } else {
        assert.equal((await execution).exitCode, 0);
        assert.equal(Buffer.concat(chunks).toString(), "first\nsecond\n");
      }
    }
    const reason = new Error("cancelled before invocation");
    await assert.rejects(run(command, ["path"], { signal: AbortSignal.abort(reason) }), error => error === reason);
  });
}

test("true and false ignore arguments and cancellation propagates", async () => {
  assert.equal((await run("true", ["--anything"])).exitCode, 0);
  assert.equal((await run("false")).exitCode, 1);
  const reason = new Error("cancelled");
  await assert.rejects(run("echo", ["not written"], { signal: AbortSignal.abort(reason) }), error => error === reason);
});


for (const [format, operands, expected] of [
  ["%a|%A", ["3.25", "-2.5"], "0xdp-2|-0XAP-2"],
  ["%ld|%lld|%llu|%Lf", ["17", "17", "17", "3.25"], "17|17|17|3.250000"],
  ["%*s", ["9", "Changed"], "  Changed"],
  ["%*s|", ["010", "hi"], "      hi|"],
  ["%*s|", ["-010", "hi"], "hi      |"],
  ["%.*s|", ["010", "1234567890"], "12345678|"],
  ["%*.*s|", ["0xa", "+010", "1234567890"], "  12345678|"],
  ["%*s|", ["  +010", "hi"], "      hi|"],
  ["%.*s", ["3", "Changed"], "Cha"],
  ["%*.*f", ["9", "2", "3.25"], "     3.25"],
  ["<%*.*s>", ["-5", "2", "abcd", "4", "1", "xyz"], "<ab   ><   x>"],
  ["%.*s|%s", ["-1", "whole", "next"], "whole|next"],
  ["%*.*f", [], "0"],
  ["%.0a|%.1a|%#a|%a", ["3.875", "3.875", "0", "-0"], "0x1p+2|0xf.8p-2|0x0.p+0|-0x0p+0"],
  ["%+012a|%.0a|%.0a|%.3A", ["3.25", "2.125", "2.375", "0"], "+0x00000dp-2|0x8p-2|0xap-2|0X0.000P+0"],
  ["%a", ["5e-324"], "0x8.18995ce7aa0e1b2p-1077"],
] as const) test(`printf accepts ${format} with ${JSON.stringify(operands)}`, async () => {
  const result = await run("printf", [format, ...operands]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
});

test("printf dynamic string precision counts bytes", async () => {
  const result = await run("printf", ["%*.*s", "3", "1", "é"]);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stdoutBytes, Buffer.from([32, 32, 195]));
});

for (const [operand, expected, diagnostic] of [
  ["08", "hi|", "value not completely converted"],
  ["03tail", " hi|", "value not completely converted"],
  ["", "hi|", "invalid number"],
] as const) test(`printf dynamic integer conversion diagnoses ${JSON.stringify(operand)}`, async () => {
  const result = await run("printf", ["%*s|", operand, "hi"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, expected);
  assert.equal(result.stderr, `printf: '${operand}': ${diagnostic}\n`);
});

test("printf dynamic directives preserve opaque format and operand bytes", async () => {
  const result = await runByteArguments("printf", [
    shellValueFromBytes(Uint8Array.of(255, ...Buffer.from("%*.*s|%lld"))),
    "4", "2", shellValueFromBytes(Uint8Array.of(254, 253, 252)), "17",
  ]);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stdout, Buffer.from([255, 32, 32, 254, 253, 124, 49, 55]));
});

test("printf extended directives flow through variables, pipes and virtual files", async () => {
  const shell = new Shell({ fs: (await fixture()), commands: new CommandRegistry(createStandardCommands()) });
  try {
    const result = await shell.exec("printf -v value '%*.*Lf|%lld|%a' 6 2 3.25 17 3.25; printf '%s' \"$value\" | cat > /work/result; cat /work/result");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "  3.25|17|0xdp-2");
  } finally { await shell.dispose(); }
});

for (const args of [["%*s", "1000001", "x"], ["%*s", "-1000001", "x"], ["%.*s", "1001", "x"], ["%.*a", "101", "1"], ["%*s", "oops", "x"]]) {
  test(`printf bounds dynamic operands ${args.join(" ")}`, async () => {
    assert.notEqual((await run("printf", args)).exitCode, 0);
  });
}

test("printf accepts C hexadecimal floating operands and existing numeric controls", async () => {
  const result = await run("printf", ["%f\n", "0x1.4p+2", "+0x1.4p+2", "0X1.4P+2", "-0x1.4p2", "0x.8p1", "0x1.p0", "0x1.8", "5.0", "0x5", "'A"]);
  assert.equal(result.stdout, "5.000000\n5.000000\n5.000000\n-5.000000\n1.000000\n1.000000\n1.500000\n5.000000\n5.000000\n65.000000\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("printf formats signed nonfinite C operands across floating directives", async () => {
  for (const specifier of ["f", "e", "g", "a", "F", "E", "G", "A"]) {
    const result = await run("printf", [`%${specifier}\n`, "NAN", "nan(payload_123)", "-nan", "+NaN", "inf", "INFINITY", "-inf", "+infinity"]);
    const expected = "nan\nnan\n-nan\nnan\ninf\ninf\n-inf\ninf\n";
    assert.equal(result.stdout, specifier === specifier.toUpperCase() ? expected.toUpperCase() : expected);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  }
  const padded = await run("printf", ["[%+08f][% 8f][%-8F]", "nan", "inf", "-inf"]);
  assert.equal(padded.stdout, "[    +nan][     inf][-INF    ]");
});

test("printf diagnoses trailing floating input and rejects nonfinite integer operands", async () => {
  // NaN payloads retain the identifier-only profile, with the numeric prefix preserved.
  for (const [operand, expected] of [
    ["0x.p2", "0.000000"], ["0x1p", "1.000000"], ["0x1p+", "1.000000"],
    ["0x1p2junk", "4.000000"], ["nan(bad!)", "nan"], ["infinite", "inf"], ["", "0.000000"],
  ] as const) {
    const result = await run("printf", ["%f", operand]);
    assert.equal(result.exitCode, 1, operand);
    assert.equal(result.stdout, expected, operand);
    assert.ok(result.stderr.includes("invalid number"), operand);
  }
  for (const operand of ["nan", "inf", "0x1p2"]) assert.equal((await run("printf", ["%d", operand])).exitCode, 1);
});

test("printf preserves hex signed zero, subnormals and exponent cancellation", async () => {
  const result = await run("printf", ["%g\n", "-0x0p0", "0x1p-1074", "0x1" + "0".repeat(300) + "p-1200"]);
  assert.equal(result.stdout, "-0\n4.94066e-324\n1\n");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
});

test("test and [ evaluate parenthesized operator expressions and -N predicate", async () => {
  for (const args of [
    ["(", "=", "=", "=", ")"],
    ["(", "=", ")", "-a", "true"],
    ["(", "!", ")", "-a", "true"],
    ["(", "-f", ")", "-a", "true"],
    ["(", "-f", ")", "-a", "(", "-d", ")"],
    ["(", "-f", ")", "-o", "true"],
    ["(", "-n", ")", "-a", "(", "-z", ")"],
  ]) {
    for (const command of ["test", "["]) {
      const res = await run(command, command === "[" ? [...args, "]"] : args);
      assert.deepEqual([res.exitCode, res.stdout, res.stderr], [0, "", ""], `${command} ${args.join(" ")}`);
    }
  }
});

test("external invoke isolates unexported functions, dispatches external pwd/true/echo, and supports --logical/--physical", async () => {
  const fs = await fixture();
  await symlinkFusePath(fs, "/work", "/alias");
  const shell = new Shell({ fs: fs, cwd: "/alias", commands: new CommandRegistry(createStandardCommands()) });
  try {
    assert.equal((await shell.exec("myfn() { echo FROM_FN; }; env -i myfn")).exitCode, 127);
    assert.equal((await shell.exec("myfn() { echo FROM_FN; }; xargs myfn <<< hi")).exitCode, 127);
    assert.equal((await shell.exec("env pwd")).stdout, "/work\n");
    assert.equal((await shell.exec("env pwd --logical")).stdout, "/alias\n");
    assert.equal((await shell.exec("env pwd --physical")).stdout, "/work\n");
    assert.equal((await shell.exec("env pwd -P -L")).stdout, "/alias\n");
    assert.match((await shell.exec("env true --version")).stdout, /^true /u);
    assert.match((await shell.exec("env echo --version")).stdout, /^echo /u);
  } finally { await shell.dispose(); }
});

test("printf supports grouping flag (%\x27d)", async () => {
  const res = await run("printf", ["%\x27d|%\x27f\n", "1234", "1234"], { env: { LC_ALL: "C" } });
  assert.equal(res.exitCode, 0);
  assert.equal(res.stdout, "1234|1234.000000\n");
});

test("printf preserves Bash string conversion flags", async () => {
  const result = await run("printf", ["<%05s>|<%05b>|<%05c>|<%05q>", "hi", "hi", "hi", "hi"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "<   hi>|<   hi>|<    h>|<   hi>");
  assert.equal(result.stderr, "");
});


test("printf invalid conversions match native Bash diagnostics, status and partial output", async () => {
  for (const format of ["%1$s %1$s", "%2$*1$d", "prefix%Z", "prefix%", "%8-2s", "X%", "end%k", "[%5%]", "%5", "%.2", "%ll"]) {
    const native = recordedNative(import.meta.url, 2, "bash", ["--noprofile", "--norc", "-c", 'printf -- "$@"', "printf", format, "hello"], {
      env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, timeout: 2000,
    });
    assert.ifError(native.error);
    assert.equal(native.signal, null);
    assert.equal(native.status, 1, format);
    for (const raw of [false, true]) {
      const result = await runByteArguments("printf", [raw ? shellValueFromBytes(Buffer.from(format)) : format, "hello"]);
      assert.equal(result.exitCode, native.status, format);
      assert.deepEqual(result.stdout, native.stdout, format);
      assert.ok(result.stderr.length > 0, format);
      assert.ok(native.stderr.toString().endsWith(result.stderr.toString()), `${format}: ${result.stderr}`);
    }
  }
});

test("printf reports invalid options with status one", async () => {
  const result = await run("printf", ["--invalid"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /invalid option/);
});

test("printf format failures propagate through shell invocation routes", async () => {
  const shell = new Shell({ fs: (await fixture()), commands: new CommandRegistry(createStandardCommands()) });
  try {
    for (const prefix of ["", "command ", "builtin ", "env "]) {
      const result = await shell.exec(`${prefix}printf 'prefix%Z'; status=$?; printf ':STATUS:%s' "$status"; exit "$status"`);
      assert.equal(result.exitCode, 1, prefix);
      assert.equal(result.stdout, "prefix:STATUS:1", prefix);
      assert.match(result.stderr, /invalid format/, prefix);
    }
    const result = await shell.exec("set -e; printf 'prefix%Z'; printf unreachable");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "prefix");
  } finally { await shell.dispose(); }
});
