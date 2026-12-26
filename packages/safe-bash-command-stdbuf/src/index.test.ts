import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, getCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createStdbufCommand, type StdbufCommandsOptions } from "./index.js";
import { shellValueFromBytes } from "safe-bash-contracts/value";

// GNU coreutils 9.11 with LC_ALL=C.
const tryHelp = "Try 'stdbuf --help' for more information.\n";
const whitespaceCases: { value: string; stream: string; exitCode: number; lineBufferError: boolean }[] =
  JSON.parse(readFileSync(new URL("./mode-whitespace-cases.json", import.meta.url), "utf8"));

for (const item of whitespaceCases) test(`native ${item.stream} mode whitespace ${JSON.stringify(item.value)}`, async () => {
  const long = item.stream === "i" ? "input" : item.stream === "o" ? "output" : "error";
  for (const options of [[`-${item.stream}`, item.value], [`-${item.stream}${item.value}`], [`--${long}=${item.value}`]]) {
    if (item.value === "" && options.length === 1 && !options[0]!.startsWith("--")) continue;
    const result = await fixture([...options, "echo", "child"]).run();
    assert.equal(result.exitCode, item.exitCode, result.stderr);
    assert.equal(result.invoked, item.exitCode === 0);
    assert.equal(result.stderr.includes("line buffering standard input is meaningless"), item.lineBufferError);
  }
});

function fixture(args: readonly string[], overrides: Partial<CommandContext> = {}) {
  let stdout = "";
  let stderr = "";
  let invoked = false;
  const argumentValues = createCommandArguments(args);
  const context: CommandContext = {
    command: "stdbuf", args: argumentValues.args, argumentValues,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
    async invoke() { invoked = true; return { exitCode: 0 }; },
    ...overrides,
  };
  return {
    context,
    async run(options?: StdbufCommandsOptions) {
      const result = await createStdbufCommand(options).execute(context);
      return { ...result, stdout, stderr, invoked };
    },
  };
}

for (const args of [
  ["-oL"], ["-o0", "-e0"], ["-i", "4K", "--output=2MiB", "--error", "L"],
  ["--input=0", "-o", "+1KB", "--"], ["-o18446744073709551615"], ["-o0Q"],
  ["-oK"], ["-oKB"], ["-oKiB"], ["-o", " \t1"], ["-o1k"], ["--out=L", "--in=0"],
]) test(`accepts buffering modes ${args.join(" ")}`, async () => {
  const result = await fixture([...args, "echo", "hi"]).run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.invoked, true);
});

for (const args of [
  [], ["echo"], ["-oL"], ["-iL", "echo"], ["-o", "" , "echo"],
  ["-o"], ["--output"], ["--unknown", "echo"], ["-x0", "echo"],
  ["-o-1", "echo"], ["-o1.5K", "echo"], ["-o1B", "echo"],
  ["-o18446744073709551616", "echo"], ["-o16E", "echo"],
  ["-o1m", "echo"], ["-o1g", "echo"], ["-o+K", "echo"], ["-o1 ", "echo"],
  ["-o18446744073709551615Q", "echo"], ["-oé", "echo"],
  ["--he=yes"], ["--ver=yes"], ["-o", "--he"], ["--", "--he"],
]) test(`rejects invalid invocation ${JSON.stringify(args)} without running a child`, async () => {
  const result = await fixture(args).run();
  assert.equal(result.exitCode, 125);
  assert.equal(result.invoked, false);
  assert.ok(result.stderr.startsWith("stdbuf: "));
});

// GNU coreutils 9.11, LC_ALL=C, 64-bit size_t. Usage errors include help;
// invalid modes report their parsing error without the help trailer.
for (const [args, stderr] of [
  [[], `stdbuf: missing operand\n${tryHelp}`],
  [["-oL"], `stdbuf: missing operand\n${tryHelp}`],
  [["echo"], `stdbuf: you must specify a buffering mode option\n${tryHelp}`],
  [["-iL", "echo"], `stdbuf: line buffering standard input is meaningless\n${tryHelp}`],
  [["--input= Lx", "echo"], `stdbuf: line buffering standard input is meaningless\n${tryHelp}`],
  [["-o"], `stdbuf: option requires an argument -- 'o'\n${tryHelp}`],
  [["--output"], `stdbuf: option '--output' requires an argument\n${tryHelp}`],
  [["-x", "echo"], `stdbuf: invalid option -- 'x'\n${tryHelp}`],
  [["--unknown", "echo"], `stdbuf: unrecognized option '--unknown'\n${tryHelp}`],
  [["--=yes", "echo"], `stdbuf: unrecognized option '--=yes'\n${tryHelp}`],
  [["-=yes", "echo"], `stdbuf: invalid option -- '='\n${tryHelp}`],
  [["-o18446744073709551616", "echo"], "stdbuf: invalid mode '18446744073709551616': Value too large for defined data type\n"],
  [["-o16E", "echo"], "stdbuf: invalid mode '16E': Value too large for defined data type\n"],
  [["-oQ", "echo"], "stdbuf: invalid mode 'Q': Value too large for defined data type\n"],
  [["-o18446744073709551616x", "echo"], "stdbuf: invalid mode '18446744073709551616x': Numerical result out of range\n"],
  [["-o16Ex", "echo"], "stdbuf: invalid mode '16Ex'\n"],
  [["-o1.5K", "echo"], "stdbuf: invalid mode '1.5K'\n"],
] as const) test(`GNU diagnostic for ${JSON.stringify(args)}`, async () => {
  const result = await fixture(args, {
    stdin: { [Symbol.asyncIterator]() { assert.fail("invalid options must not read stdin"); } },
  }).run();
  assert.deepEqual(result, { exitCode: 125, stdout: "", stderr, invoked: false });
});

for (const [option, message, trailer] of [
  ["-érest", "invalid option -- 'é'", tryHelp],
  ["-😀rest", "invalid option -- '😀'", tryHelp],
  ["-𐐀rest", "invalid option -- '𐐀'", tryHelp],
  ["-o😀", "invalid mode '😀'", ""],
  ["--😀", "unrecognized option '--😀'", tryHelp],
] as const) test(`preserves Unicode in diagnostics for ${option} without running a child`, async () => {
  const result = await fixture([option, "echo", "hidden"], { env: { LC_ALL: "C.UTF-8" } }).run();
  assert.deepEqual(result, {
    exitCode: 125, stdout: "", stderr: `stdbuf: ${message}\n${trailer}`, invoked: false,
  });
});

// Recorded GNU coreutils 9.7 C-locale mode diagnostics.
for (const [mode, escaped] of [["\u00a0L", "\\302\\240L"], ["\u20031", "\\342\\200\\2031"]] as const) {
  for (const [env, display] of [
    [{ LC_ALL: "C", LC_CTYPE: "C.UTF-8" }, escaped],
    [{ LC_ALL: "POSIX" }, escaped],
    [{ LC_ALL: "", LC_CTYPE: "C", LANG: "C.UTF-8" }, escaped],
    [{}, escaped],
    [{ LC_ALL: "C.UTF-8", LC_CTYPE: "C" }, mode],
    [{ LC_ALL: "", LC_CTYPE: "C.utf8", LANG: "C" }, mode],
    [{ LANG: "C.UTF-8" }, mode],
  ] as const) test(`mode quoting for ${JSON.stringify(mode)} with ${JSON.stringify(env)}`, async () => {
    for (const option of [["-o", mode], [`-o${mode}`], [`--output=${mode}`], ["-i", mode], [`--error=${mode}`]]) {
      const result = await fixture([...option, "echo", "child"], {
        env,
        stdin: { [Symbol.asyncIterator]() { assert.fail("invalid modes must not read stdin"); } },
      }).run();
      assert.deepEqual(result, {
        exitCode: 125, stdout: "", stderr: `stdbuf: invalid mode '${display}'\n`, invoked: false,
      });
    }
  });
}

test("forwards owned byte arguments, streams, signal, and child status", async () => {
  const argumentValues = createCommandArguments(["-oL", "probe", shellValueFromBytes(Uint8Array.of(255, 254)), "--help", "a; echo injected"]);
  const invocation = fixture([], { args: argumentValues.args, argumentValues, stdinIsDefault: false });
  const context: CommandContext = { ...invocation.context, async invoke(command, args, options) {
    assert.equal(command, "probe");
    assert.deepEqual(args, argumentValues.args.slice(2));
    assert.deepEqual(getCommandArguments({ args, argumentValues: options!.argumentValues! }).bytes(0), Uint8Array.of(255, 254));
    assert.equal(options!.stdin, context.stdin);
    assert.equal(options!.stdout, context.stdout);
    assert.equal(options!.stderr, context.stderr);
    assert.equal(options!.signal, context.signal);
    assert.equal(options!.stdinIsDefault, false);
    assert.equal(options!.externalInvocation, true);
    return { exitCode: 42 };
  } };
  assert.equal((await createStdbufCommand().execute(context)).exitCode, 42);
});

test("argument byte limits reject before invoking the child", async () => {
  const invocation = fixture(["-oL", "echo", "é"]);
  assert.equal((await invocation.run({ limits: { maxArgumentBytes: 8 } })).exitCode, 125);
  assert.equal((await invocation.run({ limits: { maxArgumentBytes: 9 } })).exitCode, 0);
  assert.throws(() => createStdbufCommand({ limits: { maxArgumentBytes: 0 } }), RangeError);
});

test("cancellation and child failures retain their identity", async () => {
  const reason = new Error("cancelled");
  const controller = new AbortController();
  controller.abort(reason);
  await assert.rejects(fixture(["-oL", "echo"], { signal: controller.signal }).run(), error => error === reason);
  await assert.rejects(fixture(["-oL", "echo"], { async invoke() { throw reason; } }).run(), error => error === reason);
});

// GNU coreutils 9.7, LC_ALL=C, with argv[0] normalized to stdbuf.
for (const [option, name] of [
  ["--he=yes", "--help"], ["--help=yes", "--help"], ["--h=", "--help"],
  ["--ver=yes", "--version"], ["--version=yes", "--version"], ["--v=", "--version"],
] as const) test(`${option} rejects an argument to the resolved information option`, async () => {
  const result = await fixture(["-oL", option, "echo", "hidden"], {
    stdin: { [Symbol.asyncIterator]() { assert.fail("invalid options must not read stdin"); } },
  }).run();
  assert.deepEqual(result, {
    exitCode: 125, stdout: "", invoked: false,
    stderr: `stdbuf: option '${name}' doesn't allow an argument\n${tryHelp}`,
  });
});

for (const option of ["--help", "--h", "--he", "--hel", "--version", "--v", "--ve", "--ver"]) test(`${option} succeeds without invoking a child`, async () => {
  const result = await fixture([option], {stdin: {[Symbol.asyncIterator]() {assert.fail("information must not read stdin");}}}).run();
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.includes("stdbuf"));
  assert.equal(result.stdout.startsWith("Usage:"), "--help".startsWith(option));
  assert.equal(result.invoked, false);
});

test("argument limit is checked before invoking a command", async () => {
  let invoked = false;
  const context: CommandContext = {
    command: "stdbuf", args: ["-o0", "echo", "large"], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
    signal: new AbortController().signal,
    async invoke() { invoked = true; return { exitCode: 0 }; },
  };
  assert.equal((await createStdbufCommand({ limits: { maxArgumentBytes: 4 } }).execute(context)).exitCode, 125);
  assert.equal(invoked, false);
});

for (const option of ["é", "😀", "𐐀"]) test(`invalid short option preserves ${option}`, async () => {
  assert.deepEqual(await fixture([`-${option}suffix`, "echo", "hidden"]).run(), {
    exitCode: 125, stdout: "", stderr: `stdbuf: invalid option -- '${option}'\n${tryHelp}`, invoked: false,
  });
});

// GNU coreutils 9.11 help contract, adapted to the virtual stream boundary.
test("help explains buffering modes, size suffixes, and command exit statuses", async () => {
  const result = await fixture(["--help"], {
    stdin: { [Symbol.asyncIterator]() { assert.fail("help must not read stdin"); } },
  }).run();
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.invoked, false);
  for (const explanation of [
    "-i, --input=MODE", "-o, --output=MODE", "-e, --error=MODE",
    "--help", "--version", "line buffered", "invalid with standard input",
    "unbuffered", "fully buffered", "MODE bytes",
    "KB 1000, K 1024, MB 1000*1000, M 1024*1024",
    "G,T,P,E,Z,Y,R,Q", "KiB=K, MiB=M",
    "125", "126", "127", "cannot be invoked", "cannot be found",
    "exit status of COMMAND", "virtual streams are unchanged",
  ]) assert.ok(result.stdout.includes(explanation), `missing help: ${explanation}`);
});

test("version identifies the Safe Bash command package release", async () => {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const result = await fixture(["--version"], {
    stdin: { [Symbol.asyncIterator]() { assert.fail("version must not read stdin"); } },
  }).run();
  assert.deepEqual(result, {
    exitCode: 0, stdout: `stdbuf (safe-bash) ${version}\n`, stderr: "", invoked: false,
  });
});

for (const [exitCode, reason] of [[126, "Permission denied"], [127, "No such file or directory"]] as const) {
  test(`reports a launch failure with status ${exitCode}`, async () => {
    const invocation = fixture(["-oL", "can't-run"], { async invoke(_command, _args, options) {
      assert.ok(options?.onLaunchFailure);
      await options.onLaunchFailure(reason);
      return { exitCode, launchFailure: true };
    } });
    assert.deepEqual(await invocation.run(), {
      exitCode, launchFailure: true, stdout: "", invoked: false,
      stderr: `stdbuf: failed to run command "can't-run": ${reason}\n`,
    });
  });
}
