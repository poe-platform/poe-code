import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type CommandDefinition } from "safe-bash-contracts";
import { createExpandCommand, createExpandCommands } from "./index.js";

async function run(args: readonly string[], command: CommandDefinition = createExpandCommand(), input?: string, env = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "", reads = 0;
  const result = await command.execute({
    command: "expand", args: values.args, argumentValues: values, cwd: "/", env,
    fs: createMemoryFuseFileSystem(),
    stdin: { async *[Symbol.asyncIterator]() {
      reads++;
      assert.notEqual(input, undefined, "information and argument errors must not read stdin");
      yield new TextEncoder().encode(input);
    } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { exitCode: result.exitCode, stdout, stderr, reads };
}

// GNU coreutils 9.5 expand.c parses tab syntax while processing options;
// zero/ascending/mutually-exclusive stop checks happen after help/version.
for (const option of ["--help", "--version"]) {
  test(`expand accepts ${option} prefixes and preceding legacy tabs without opening input`, async () => {
    const expected = await run([option]);
    assert.equal(expected.exitCode, 0);
    assert.equal(expected.stderr, "");
    assert.equal(expected.reads, 0);
    assert.ok(expected.stdout.startsWith(option === "--help" ? "Usage: expand " : "expand ("));
    for (let length = 3; length <= option.length; length++) {
      for (const prefix of [[], ["-4"], ["-i4"], ["-t", "4"], ["--tab=4"], ["--ini"], ["/missing"]]) {
        assert.deepEqual(await run([...prefix, option.slice(0, length), "--unknown"]), expected);
      }
    }
    for (const tabs of ["0", "4,2", "4,+2,/8"]) {
      assert.deepEqual(await run(["-t", tabs, option]), expected);
    }
    assert.deepEqual(await run([option, "-t", "bad"]), expected);
  });
}

test("expand reports malformed tab specifications before later information", async () => {
  for (const [args, diagnostic] of [
    [["-t", "bad", "--help"], "tab size contains invalid character(s): 'bad'"],
    [["--tab=bad", "--ver"], "tab size contains invalid character(s): 'bad'"],
    [["-4bad", "--help"], "tab size contains invalid character(s): 'bad'"],
    [["-t", "--help"], "tab size contains invalid character(s): '--help'"],
    [["--tabs", "--ver"], "tab size contains invalid character(s): '--ver'"],
    [["-t", "+4", "-t", "+2", "--help"], "'+' specifier only allowed with the last value"],
  ] as const) {
    const result = await run(args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.equal(result.reads, 0);
    assert.equal(result.stderr, `expand: ${diagnostic}\n`);
  }
});

test("expand keeps option boundaries and first information option precedence", async () => {
  assert.deepEqual(await run(["--he", "--ver"]), await run(["--help"]));
  assert.deepEqual(await run(["--ver", "--he"]), await run(["--version"]));
  for (const args of [["--unknown", "--he"], ["--he=yes", "--version"], ["--ver=", "--help"],
    ["--", "--help"], ["-t0"], ["-t4,2"]]) {
    const result = await run(args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.equal(result.reads, 0);
    assert.ok(result.stderr.length > 0);
  }
  const posix = await run(["/missing", "--help"], undefined, undefined, { POSIXLY_CORRECT: "1" });
  assert.equal(posix.exitCode, 1);
  assert.equal(posix.stdout, "");
});

test("expand factory preserves conversion and ordered argument errors", async () => {
  const command = createExpandCommands()[0]!;
  assert.deepEqual(await run(["-4"], command, "a\tb\n"), {
    exitCode: 0, stdout: "a   b\n", stderr: "", reads: 1,
  });
  assert.deepEqual(await run(["--he"], command), await run(["--help"]));
  const result = await run(["-t", "bad", "--help"], command);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.reads, 0);
});

test("expand information respects argument and output budgets", async () => {
  for (const limits of [{ maxArgumentBytes: 2 }, { maxOutputBytes: 8 }]) {
    const result = await run(["--help"], createExpandCommand({ limits }));
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.reads, 0);
    assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
  }
});

// GNU 9.5 stores tab stops in uintmax_t (64 bits), independently of input size.
test("expand accepts uint64 tab stops without allocating their width", async () => {
  for (const tabs of ["9007199254740991", "9007199254740992", "9007199254740993",
    "18446744073709551615", "9007199254740992,9007199254740993",
    "4,+9007199254740993", "4,/18446744073709551615"]) {
    for (const input of ["", "abc\n"]) {
      assert.deepEqual(await run(["-t", tabs], undefined, input), {
        exitCode: 0, stdout: input, stderr: "", reads: 1,
      }, tabs);
    }
  }
  assert.deepEqual(await run(["-t", "4,9007199254740993"], undefined, "a\tb\n"), {
    exitCode: 0, stdout: "a   b\n", stderr: "", reads: 1,
  });
});

test("expand rejects overflowing and descending uint64 stops before reading", async () => {
  for (const tabs of ["18446744073709551616", "9007199254740993,9007199254740992"]) {
    const result = await run(["-t", tabs]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.reads, 0);
    assert.ok(result.stderr.length > 0);
  }
});

test("expand huge tabs still obey the output budget", async () => {
  for (const tabs of ["9007199254740993", "18446744073709551615", "4,+9007199254740993", "4,/9007199254740993"]) {
    const result = await run(["-t", tabs], createExpandCommand({ limits: { maxOutputBytes: 16 } }), "\t\t");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.reads, 1);
    assert.ok(result.stderr.includes("output limit exceeded"), result.stderr);
  }
});

// Recorded GNU expand diagnostics in the C locale, matching coreutils 9.5
// expand-common.c. No host reference commands run in this suite.
for (const [tabs, diagnostic] of [
  ["4bad,8", "tab size contains invalid character(s): 'bad,8'"],
  ["4,2", "tab sizes must be ascending"],
  ["4,4", "tab sizes must be ascending"],
  ["4,0", "tab size cannot be 0"],
  ["4+2", "'+' specifier not at start of number: '+2'"],
  ["4/2", "'/' specifier not at start of number: '/2'"],
  ["4+2x", "'+' specifier not at start of number: '+2x'\nexpand: tab size contains invalid character(s): 'x'"],
  ["4,+2,8", "'+' specifier only allowed with the last value"],
  ["4,/2,8", "'/' specifier only allowed with the last value"],
  ["4,+2,/8", "'/' specifier is mutually exclusive with '+'"],
  ["18446744073709551616", "tab stop is too large '18446744073709551616'"],
  ["4,18446744073709551616,8", "tab stop is too large '18446744073709551616'"],
] as const) {
  test(`expand diagnoses tab list ${tabs} without reading input`, async () => {
    assert.deepEqual(await run(["-t", tabs, "/missing"]), {
      exitCode: 1, stdout: "", stderr: `expand: ${diagnostic}\n`, reads: 0,
    });
  });
}

test("expand help explains tab widths, repeat origins and finite-list fallback", async () => {
  const result = await run(["--help"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.reads, 0);
  for (const text of ["--tabs=N", "not 8", "comma or blank separated", "/N", "+N",
    "first column", "last specified tab stop", "one space"]) {
    assert.ok(result.stdout.includes(text), text);
  }
});

test("expand preserves finite, absolute and relative tab expansion", async () => {
  for (const [tabs, output] of [
    ["3,5", "a  b c d e\n"],
    ["3,5,/4", "a  b c  d   e\n"],
    ["3,5,+4", "a  b c   d   e\n"],
    ["3,, \t5", "a  b c d e\n"],
  ]) {
    assert.deepEqual(await run(["-t", tabs!], undefined, "a\tb\tc\td\te\n"), {
      exitCode: 0, stdout: output, stderr: "", reads: 1,
    });
  }
});
