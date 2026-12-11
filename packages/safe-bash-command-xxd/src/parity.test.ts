import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createXxdCommand } from "./index.js";

async function run(args: string[], input: string | Uint8Array = "", fs = createMemoryFuseFileSystem(), context: Partial<Pick<CommandContext, "shellPredicates">> = {}) {
  const values = createCommandArguments(args);
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const result = await createXxdCommand().execute({
    ...context,
    command: "xxd", args: values.args, argumentValues: values, cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  const bytes = Buffer.concat(chunks);
  return { ...result, bytes, stdout: bytes.toString(), stderr };
}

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
  for (const seek of ["-2", "+-2"]) {
    const result = await run(["-s", seek, "/data"], "", fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "00000004: 6566                                     ef\n");
  }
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
// Native xxd versions differ in SGR grouping and whether binary digits are colored.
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
            // The supported binary contract colors only the character column.
            spans.push([byte.toString(binary ? 2 : 16).padStart(binary ? 8 : 2, "0"), binary ? "0" : `1;3${colors[byte]}`]);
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
  ["-p", "000941c1ff\n"],
  ["-i", "  0x00, 0x09, 0x41, 0xc1, 0xff\n"],
]) {
  test(`-R always leaves ${mode} output uncolored`, async () => {
    const result = await run(["-Ralways", mode!], Uint8Array.of(0, 9, 65, 193, 255));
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

test("-R auto uses the command's terminal capability and never overrides it", async () => {
  const context = { shellPredicates: {
    variable: () => false, reference: () => false, option: () => false,
    terminal: (descriptor: number) => descriptor === 1,
  } };
  for (const when of ["auto", "never"]) {
    const result = await run(["-R", when], "abcd", undefined, context);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.includes("\x1b["), when === "auto");
  }
});

test("invalid color policies fail before opening output files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/output", Buffer.from("keep me"));
  const result = await run(["-R", "invalid", "-", "/output"], "abcd", fs);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "xxd: invalid color mode 'invalid'\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "keep me");
});
