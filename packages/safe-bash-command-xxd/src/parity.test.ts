import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createXxdCommand } from "./index.js";

async function run(args: string[], input: string | Uint8Array = "", fs = createMemoryFuseFileSystem(), context: Partial<Pick<CommandContext, "shellPredicates" | "stdin" | "env">> = {}) {
  const values = createCommandArguments(args);
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const result = await createXxdCommand().execute({
    ...context,
    command: "xxd", args: values.args, argumentValues: values, cwd: "/", env: context.env ?? {}, fs: fs,
    stdin: context.stdin ?? toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  const bytes = Buffer.concat(chunks);
  return { ...result, bytes, stdout: bytes.toString(), stderr };
}

// Recorded from Vim xxd 2025-11-26 (v9.1.2000). Odd clamped groups use
// XOR byte positions and can overwrite the beginning of the character column.
for (const { args, rows } of [
  ...[[], ["-g", "0"], ["-g", "4"], ["-g", "8"]].map(group => ({
    args: ["-e", "-c", "3", ...group],
    rows: [
      ["", ""],
      ["a", "00000000:     61  a\n"],
      ["ab", "00000000:     61 62b\n"],
      ["abc", "00000000: 63  61 62bc\n"],
      ["abcdefgh", "00000000: 63  61 62bc\n00000003: 66  64 65ef\n00000006:     67 68h\n"],
    ],
  })),
  {
    args: ["-e", "-c", "7", "-g", "8"],
    rows: [
      ["", ""],
      ["a", "00000000:             61  a\n"],
      ["abc", "00000000:         63  61 62bc\n"],
      ["abcdefg", "00000000: 67  6566636461 62bcdefg\n"],
      ["abcdefgh", "00000000: 67  6566636461 62bcdefg\n00000007:             68  h\n"],
    ],
  },
  {
    args: ["-e", "-c", "2", "-g", "3"],
    rows: [["abc", "00000000: 6261  ab\n00000002:   63  c\n"]],
  },
  {
    args: ["-e", "-c", "4", "-g", "8"],
    rows: [["abcdefg", "00000000: 64636261  abcd\n00000004:   676665  efg\n"]],
  },
]) {
  for (const [input, expected] of rows) {
    test(`clamped little-endian ${args.join(" ")} preserves ${input!.length} input bytes`, async () => {
      const bytes = Buffer.from(input!);
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input", bytes);
      for (const chunkSize of [1, 4, 16]) {
        const result = await run(args, bytes, fs, { stdin: (async function* () {
          for (let start = 0; start < bytes.length; start += chunkSize) yield bytes.subarray(start, start + chunkSize);
        })() });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, expected);
        assert.equal(bytes.toString(), input);
      }
      const result = await run([...args, "/input"], "", fs);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
      assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), input);
    });
  }
}

test("explicit in-range non-power-of-two little-endian groups remain invalid", async () => {
  for (const columns of ["3", "8"]) {
    for (const input of ["", "abc"]) {
      const result = await run(["-e", "-c", columns, "-g", "3"], input);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "xxd: number of octets per group must be a power of 2 with -e\n");
    }
  }
});

test("seek past EOF succeeds with empty output", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data", Buffer.from("abc"));
  const result = await run(["-s", "100", "/data"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
});

test("negative file seeks use EOF and preserve addresses", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data", Buffer.from("abcdef"));
  const result = await run(["-s", "-2", "/data"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "00000004: 6566                                     ef\n");
  assert.deepEqual(await run(["-s", "+-2", "/data"], "", fs), {
    exitCode: 4, stdout: "", stderr: "xxd: Sorry, cannot seek.\n", bytes: Buffer.alloc(0),
  });
  assert.equal((await run(["-s", "-7", "/data"], "", fs)).exitCode, 4);
});

test("autoskip collapses zero runs, preserves final line, and toggles", async () => {
  const input = new Uint8Array(80);
  for (const flag of ["-a", "-autoskip"]) {
    const result = await run([flag], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "00000000: 0000 0000 0000 0000 0000 0000 0000 0000  ................\n*\n00000040: 0000 0000 0000 0000 0000 0000 0000 0000  ................\n");
    const reversed = await run(["-r"], result.stdout);
    assert.equal(reversed.exitCode, 0, reversed.stderr);
    assert.deepEqual(reversed.bytes, Buffer.from(input));
  }
  for (const args of [["-a", "-a"], ["-a", "-autoskip"], ["-autoskip", "-autoskip"], ["-a", "-a", "-a"]]) {
    const result = await run(args, input);
    assert.equal(result.exitCode, 0, result.stderr);
    // Recorded xxd 2023-10-25 output for even and odd autoskip toggles.
    assert.equal(result.stdout, args.length === 3
      ? "00000000: 0000 0000 0000 0000 0000 0000 0000 0000  ................\n*\n00000040: 0000 0000 0000 0000 0000 0000 0000 0000  ................\n"
      : "00000000: 0000 0000 0000 0000 0000 0000 0000 0000  ................\n00000010: 0000 0000 0000 0000 0000 0000 0000 0000  ................\n00000020: 0000 0000 0000 0000 0000 0000 0000 0000  ................\n00000030: 0000 0000 0000 0000 0000 0000 0000 0000  ................\n00000040: 0000 0000 0000 0000 0000 0000 0000 0000  ................\n");
  }
});

test("capitalize affects include identifiers and length suffix only", async () => {
  for (const flag of ["-C", "-capitalize"]) {
    const result = await run(["-i", flag, "-n", "a-b"], "z");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "unsigned char A_B[] = {\n  0x7a\n};\nunsigned int A_B_LEN = 1;\n");
  }
});

test("reverse pads initial and interior sparse addresses", async () => {
  const result = await run(["-r"], "00000004: 4142  AB\n00000008: 43  C\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.bytes, Buffer.from([0, 0, 0, 0, 65, 66, 0, 0, 67]));
});

test("file operands write forward and reversed bytes with empty stdout", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("AB"));
  const forward = await run(["-p", "/input", "/dump"], "", fs);
  assert.equal(forward.exitCode, 0, forward.stderr);
  assert.equal(forward.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/dump")), "4142\n");
  const reverse = await run(["-r", "-p", "/dump", "/output"], "", fs);
  assert.equal(reverse.exitCode, 0, reverse.stderr);
  assert.equal(reverse.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "AB");
});

for (const flag of ["-seek", "-skip"]) {
  test(`${flag} accepts a seek followed by a long length option`, async () => {
    const result = await run([flag, "2", "-len", "3"], "abcdefgh");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "00000002: 6364 65                                  cde\n");
  });
}

for (const when of ["never", "auto"]) {
  test(`-R ${when} produces plain output on a nonterminal stream`, async () => {
    const result = await run(["-R", when, "-l", "4"], "abcdefgh");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "00000000: 6162 6364                                abcd\n");
  });
}

test("-E displays the EBCDIC character column", async () => {
  const result = await run(["-E"], "abcd");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "00000000: 6162 6364                                /...\n");
});

function ansiCells(output: string) {
  const cells: [string, string][] = [];
  let style = "0";
  for (const [index, part] of output.split("\x1b[").entries()) {
    let text = part;
    if (index > 0) {
      const end = part.indexOf("m");
      style = part.slice(0, end);
      assert.ok(["0", "1;31", "1;32", "1;33", "1;34", "1;37"].includes(style), `Unexpected SGR: ${style}`);
      text = part.slice(end + 1);
    }
    for (const character of text) cells.push([character, style]);
  }
  assert.equal(style, "0", "output must restore the default style");
  return cells;
}

test("colored cells ignore equivalent SGR grouping and retain color and intensity", () => {
  const expected = [["3", "1;32"], ["0", "1;32"], ["3", "1;32"], ["1", "1;32"]];
  assert.deepEqual(ansiCells("\x1b[1;32m30\x1b[0m\x1b[1;32m31\x1b[0m"), expected);
  assert.deepEqual(ansiCells("\x1b[1;32m3031\x1b[0m"), expected);
  assert.notDeepEqual(ansiCells("\x1b[1;31m3031\x1b[0m"), expected);
  assert.notDeepEqual(ansiCells("3031"), expected);
  assert.throws(() => ansiCells("\x1b[32m3031\x1b[0m"));
});

// Fixed cells for bytes 00..ff. Digits are bold ANSI foreground colors:
// 1 red (other), 2 green (printable), 3 yellow (whitespace), 4 blue (ff), 7 white (00).
// Vim xxd 2026-06-16 colors both data digits and character cells.
const colorFixtures = [
  { mode: [], rows: [
    ["................", "7111111113311311"],
    ["................", "1111111111111111"],
    [" !\"#$%&'()*+,-./", "2222222222222222"],
    ["0123456789:;<=>?", "2222222222222222"],
    ["@ABCDEFGHIJKLMNO", "2222222222222222"],
    ["PQRSTUVWXYZ[\\]^_", "2222222222222222"],
    ["`abcdefghijklmno", "2222222222222222"],
    ["pqrstuvwxyz{|}~.", "2222222222222221"],
    ["................", "1111111111111111"],
    ["................", "1111111111111111"],
    ["................", "1111111111111111"],
    ["................", "1111111111111111"],
    ["................", "1111111111111111"],
    ["................", "1111111111111111"],
    ["................", "1111111111111111"],
    ["................", "1111111111111114"],
  ] },
  { mode: ["-E"], rows: [
    ["................", "7111131111111311"],
    ["................", "1111111111111111"],
    ["................", "1111131111111111"],
    ["................", "1111111111111111"],
    [" ...........<(+|", "2111111111122222"],
    ["&.........!$*);~", "2111111111222222"],
    ["-/.........,%_>?", "2211111111122222"],
    [".........`:#@'=\"", "1111111112222222"],
    [".abcdefghi......", "1222222222111111"],
    [".jklmnopqr^.....", "1222222222211111"],
    ["..stuvwxyz...[..", "1122222222111211"],
    [".............]..", "1111111111111211"],
    ["{ABCDEFGHI......", "2222222222111111"],
    ["}JKLMNOPQR......", "2222222222111111"],
    ["\\.STUVWXYZ......", "2122222222111111"],
    ["0123456789......", "2222222222111114"],
  ] },
];

for (const { mode, rows } of colorFixtures) {
  for (const binary of [false, true]) {
    for (const columns of [16, 13]) {
      const args = ["-Ralways", "-c", String(columns), ...mode, ...(binary ? ["-b"] : [])];
      test(`${args.join(" ")} preserves every byte's colored cells and row alignment`, async () => {
        const characters = rows.map(row => row[0]).join("");
        const colors = rows.map(row => row[1]).join("");
        const input = Uint8Array.from({ length: 256 }, (_, byte) => byte);
        const expected: [string, string][] = [];
        for (let offset = 0; offset < input.length; offset += columns) {
          const spans: [string, string][] = [[`${offset.toString(16).padStart(8, "0")}: `, "0"]];
          const row = input.subarray(offset, offset + columns);
          for (const [index, byte] of row.entries()) {
            if (index > 0 && (binary || index % 2 === 0)) spans.push([" ", "0"]);
            spans.push([byte.toString(binary ? 2 : 16).padStart(binary ? 8 : 2, "0"), `1;3${colors[byte]}`]);
          }
          const characterColumn = binary ? (columns === 16 ? 155 : 128) : (columns === 16 ? 51 : 44);
          spans.push([" ".repeat(characterColumn - spans.reduce((length, [text]) => length + text.length, 0)), "0"]);
          for (const byte of row) spans.push([characters[byte]!, `1;3${colors[byte]}`]);
          spans.push(["\n", "0"]);
          for (const [text, style] of spans) {
            for (const character of text) expected.push([character, style]);
          }
        }
        const result = await run(args, input);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(ansiCells(result.stdout), expected);
      });
    }
  }
}

for (const [mode, expected] of [
  ["-i -b", "  0b00000000, 0b00001001, 0b01000001, 0b11000001, 0b11111111\n"],
  ["-p", "000941c1ff\n"],
  ["-i", "  0x00, 0x09, 0x41, 0xc1, 0xff\n"],
]) {
  test(`-R always leaves ${mode} output uncolored`, async () => {
    const result = await run(["-Ralways", ...mode!.split(" ")], Uint8Array.of(0, 9, 65, 193, 255));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}

test("color escapes preserve partial row alignment", async () => {
  for (const mode of [[], ["-b"], ["-e"], ["-E"]]) {
    const result = await run(["-R", "always", ...mode], "abcd");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.replaceAll(/\x1b\[[0-9;]*m/gu, ""), (await run(mode, "abcd")).stdout);
    assert.ok(result.stdout.includes("\x1b["));
  }
});

// Vim xxd 2026-06-16 (70af076f9522ecfad79393aae91e6074f391d395):
// nonempty NO_COLOR disables the default; explicit -R overrides the environment.
for (const [args, terminal, noColor, colored] of [
  [[], true, undefined, true],
  [[], true, "", true],
  [[], true, "1", false],
  [[], false, undefined, false],
  [["-Rauto"], true, "1", true],
  [["-Rauto"], false, undefined, false],
  [["-Rnever"], true, undefined, false],
  [["-Ralways"], false, "1", true],
] as const) {
  test(`terminal color policy ${JSON.stringify({ args, terminal, noColor })}`, async () => {
    const context = {
      env: noColor === undefined ? {} : { NO_COLOR: noColor },
      shellPredicates: {
        variable: () => false, reference: () => false, option: () => false,
        terminal: (descriptor: number) => terminal && descriptor === 1,
      },
    };
    for (const mode of [[], ["-b"]]) {
      const result = await run([...args, ...mode, "-c1"], "A", undefined, context);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      const digits = mode.length ? "01000001" : "41";
      assert.deepEqual(ansiCells(result.stdout), [
        ...Array.from("00000000: ", character => [character, "0"]),
        ...Array.from(digits, character => [character, colored ? "1;32" : "0"]),
        [" ", "0"], [" ", "0"], ["A", colored ? "1;32" : "0"], ["\n", "0"],
      ]);
    }
  });
}

test("automatic color respects output files and the explicit stdout operand", async () => {
  const fs = createMemoryFuseFileSystem();
  const context = { shellPredicates: {
    variable: () => false, reference: () => false, option: () => false,
    terminal: (descriptor: number) => descriptor === 1,
  } };
  for (const args of [[], ["-Rauto"], ["-Ralways"]]) {
    const file = await run([...args, "-c1", "-", "/dump"], "A", fs, context);
    assert.equal(file.exitCode, 0);
    assert.equal(file.stderr, "");
    assert.equal(file.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/dump")), args[0] === "-Ralways"
      ? "00000000: \x1b[1;32m41\x1b[0m  \x1b[1;32mA\x1b[0m\n"
      : "00000000: 41  A\n");
    const stdout = await run([...args, "-c1", "-", "-"], "A", fs, context);
    assert.equal(stdout.exitCode, 0);
    assert.equal(stdout.stderr, "");
    assert.equal(stdout.stdout, "00000000: \x1b[1;32m41\x1b[0m  \x1b[1;32mA\x1b[0m\n");
  }
});

test("invalid color policies fail before opening output files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/output", Buffer.from("keep me"));
  const result = await run(["-R", "invalid", "-", "/output"], "abcd", fs);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "xxd: invalid color mode 'invalid'\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "keep me");
});

// Recorded with Vim xxd 2026-06-16 (70af076f9522ecfad79393aae91e6074f391d395).
test("binary reverse decodes addressed bits and preserves sparse file patches", async () => {
  const dump = "00000002: 01000001 11111111  A.\n00000000: 01000010  B\n";
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/output", Uint8Array.of(1, 2, 3, 4, 5));
  const result = await run(["-r", "-b", "-", "/output"], dump, fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "");
  assert.deepEqual(await readFuseFile(fs, "/output"), Uint8Array.of(66, 2, 65, 255, 5));
  const stream = await run(["-r", "-b", "-s", "1"], "00000001: 01000001 11111111\n");
  assert.equal(stream.exitCode, 0, stream.stderr);
  assert.deepEqual(stream.bytes, Buffer.from([0, 0, 65, 255]));
});

test("binary reverse round trips grouped partial rows and honors columns", async () => {
  const input = Uint8Array.from({ length: 256 }, (_, index) => index);
  for (const group of [0, 1, 2]) {
    const dump = await run(["-b", "-c", "7", "-g", String(group)], input);
    const result = await run(["-r", "-b", "-c", "7"], dump.bytes);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.bytes, Buffer.from(input));
  }
  const result = await run(["-r", "-b", "-c", "1"], "00000000: 01000001 11111111\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "A");
});

for (const [args, input, expected] of [
  [["-b"], "AB", "  0b01000001, 0b01000010\n"],
  [["-b", "-u", "-t"], "AB", "  0b01000001, 0b01000010, 0b00000000\n"],
  [["-b", "-c", "0"], "ABCDEFG", "  0b01000001, 0b01000010, 0b01000011, 0b01000100, 0b01000101, 0b01000110,\n  0b01000111\n"],
  [["-t", "-c", "2"], "AB", "  0x41, 0x42,\n  0x00\n"],
  [["-t"], "", "  0x00"],
  [["-t", "-l", "2"], "AB", "  0x41, 0x42\n"],
  [["-t", "-l", "3"], "AB", "  0x41, 0x42, 0x00\n"],
  [["-t", "-l", "0"], "AB", ""],
] as const) {
  test(`C include ${args.join(" ")} for ${JSON.stringify(input)}`, async () => {
    const result = await run(["-i", ...args, "-n", "data"], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const length = args.some(arg => arg === "-l") && args.at(-1) === "0" ? 0 : input.length;
    assert.equal(result.stdout, `unsigned char data[] = {\n${expected}};\nunsigned int data_len = ${length};\n`);
  });
}


test("binary reverse retains partial bytes across input chunks", async () => {
  const result = await run(["-r", "-b"], "", undefined, {
    stdin: (async function* () {
      for (const character of "00000000: 01000001 11111111\r\n00000002: 01000010") {
        yield new TextEncoder().encode(character);
      }
    })(),
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.bytes, Buffer.from([65, 255, 66]));
});


// Vim xxd 2026-06-16 (70af076f9522ecfad79393aae91e6074f391d395).
for (const args of [["-h"], ["-help"], ["--help"], ["-h", "-v"]]) {
  test(`${args.join(" ")} prints usage without touching input or output`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/output", Buffer.from("keep"));
    const result = await run([...args, "/missing", "/output"], "", fs, {
      stdin: (async function* () { yield await Promise.reject(new Error("must not read stdin")); })(),
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.startsWith("Usage:\n       xxd [options] [infile [outfile]]\n"));
    assert.ok(result.stderr.includes("    -E          show characters in EBCDIC. Default ASCII.\n"));
    assert.ok(result.stderr.includes("    -h          print this summary.\n"));
    assert.ok(result.stderr.endsWith('    -v          show version: "xxd 2026-06-16 by Juergen Weigert et al.".\n'));
    assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "keep");
  });
}

for (const args of [["-v"], ["-version"], ["--version"], ["-v", "-h"], ["-version", "--unknown"]]) {
  test(`${args.join(" ")} reports version immediately on stderr`, async () => {
    const result = await run(args, "", undefined, {
      stdin: (async function* () { yield await Promise.reject(new Error("must not read stdin")); })(),
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "xxd 2026-06-16 by Juergen Weigert et al.\n");
  });
}

for (const { args, input, expected } of [
  { args: ["-EBCDIC"], input: "abcd", expected: "00000000: 6162 6364                                /...\n" },
  { args: ["--EBCDIC"], input: "abcd", expected: "00000000: 6162 6364                                /...\n" },
  { args: ["--plain"], input: "ab", expected: "6162\n" },
  { args: ["-post"], input: "ab", expected: "6162\n" },
  { args: ["-pu"], input: "z", expected: "7a\n" },
  { args: ["--plain", "--cols", "2", "--length", "3"], input: "abcd", expected: "6162\n63\n" },
  { args: ["--plain", "--skip", "1", "--len", "2"], input: "abcd", expected: "6263\n" },
  { args: ["--group", "1", "--offset", "2", "--c2"], input: "ab", expected: "00000002: 61 62  ab\n" },
  { args: ["--include", "--capitalize", "--name", "-help"], input: "z", expected: "unsigned char _HELP[] = {\n  0x7a\n};\nunsigned int _HELP_LEN = 1;\n" },
  { args: ["--revert", "--plain"], input: "6162", expected: "ab" },
  { args: ["-p", "-c2", "-l3"], input: "abcd", expected: "6162\n63\n" },
]) {
  test(`lazy option spelling ${args.join(" ")}`, async () => {
    const result = await run(args, input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}

test("option parsing stops at the first operand or --", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("ab"));
  await writeFuseFile(fs, "/-version", Buffer.from("z"));
  const output = await run(["-p", "/input", "-help"], "", fs);
  assert.equal(output.exitCode, 0, output.stderr);
  assert.equal(output.stdout, "");
  assert.equal(output.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/-help")).toString(), "6162\n");
  const input = await run(["-p", "--", "-version"], "", fs);
  assert.equal(input.exitCode, 0, input.stderr);
  assert.equal(input.stdout, "7a\n");
  assert.equal(input.stderr, "");
});
