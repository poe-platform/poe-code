import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createOdCommand, createOdCommands, odCommands } from "./index.js";

test("od command definition exports standard contract", () => {
  const def = createOdCommand();
  assert.equal(def.name, "od");
  assert.equal(typeof def.execute, "function");
  assert.equal(createOdCommands().length, 1);
  assert.equal(odCommands().name, "od-commands");
});

import { createMemoryFuseFileSystem, createOverlayFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { collectText, createBytePipe, createCommandArguments } from "safe-bash-contracts";

async function run(args: string[], fs: FuseFileSystem, maxInputBytes = 1024, input = "", chunkSize = 65536) {
  const stdout = createBytePipe();
  const stderr = createBytePipe();
  const result = await createOdCommand({ limits: { maxInputBytes } }).execute({
    command: "od", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: fs,
    stdin: (async function* () {
      const bytes = new TextEncoder().encode(input);
      for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
    })(), stdout: stdout.writable, stderr: stderr.writable,
    signal: new AbortController().signal,
  });
  await stdout.close();
  await stderr.close();
  return { ...result, stdout: await collectText(stdout.readable, {}), stderr: await collectText(stderr.readable, {}) };
}

test("od accepts Infinity through nested and legacy limit options", () => {
  assert.doesNotThrow(() => createOdCommand({ limits: { maxInputBytes: Infinity } }));
  assert.doesNotThrow(() => odCommands({ maxInputBytes: Infinity }));
});

test("od reads native overlay files with bounded reads and enforces limits", async () => {
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/16", new TextEncoder().encode("hello\0"));
  const fs = createOverlayFuseFileSystem({ lower, upper: createMemoryFuseFileSystem() });
  const read = fs.read.bind(fs);
  const counts: number[] = [];
  fs.read = async (...args) => { counts.push(args[3]); return read(...args); };
  const result = await run(["16"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.length > 0);
  assert.ok(counts.length > 0 && counts.every(count => count > 0 && count <= 65536));
  const limited = await run(["16"], fs, 2);
  assert.notEqual(limited.exitCode, 0);
  assert.ok(limited.stderr.includes("input limit"));
});

for (const flag of ["-w", "--width", "--strings"]) {
  test(`od ${flag} preserves numeric file operands`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/16", new TextEncoder().encode("hello\0"));
    const result = await run([flag, "16"], fs);
    const explicit = await run([flag, "--", "16"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, explicit.stdout);
    assert.ok(result.stdout.includes(flag.includes("S") || flag.includes("strings") ? "hello" : "0000006"));
  });
}

for (const value of [-1, NaN, -Infinity, 1.5]) {
  test(`od rejects invalid limit ${value}`, () => {
    assert.throws(() => createOdCommand({ limits: { maxInputBytes: value } }), RangeError);
  });
}

for (const [short, long] of [["-w2", "--width=2"], ["-S6", "--strings=6"]]) {
  test(`od accepts attached arguments ${short} and ${long}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/16", new TextEncoder().encode("hello\0"));
    const a = await run([short!, "16"], fs);
    const b = await run([long!, "16"], fs);
    assert.equal(a.exitCode, 0, a.stderr);
    assert.equal(b.exitCode, 0, b.stderr);
    assert.equal(a.stdout, b.stdout);
    if (short === "-S6") assert.equal(a.stdout, "");
    else assert.equal(a.stdout.split("\n").length, 5);
  });
}

test("od retains rows before a missing operand and continues later operands", async () => {
 const fs = createMemoryFuseFileSystem();
 await writeFuseFile(fs, "/first", Uint8Array.from({ length: 64 }, (_, i) => i));
 await writeFuseFile(fs, "/last", Uint8Array.of(255));
 const expected = await run(["-tx1", "/first", "/last"], fs);
 const actual = await run(["-tx1", "/first", "/missing", "/last"], fs);
 assert.equal(actual.exitCode, 1);
 assert.equal(actual.stdout, expected.stdout);
 assert.ok(actual.stderr.includes("missing"));
});

for (const failure of ["stream", "limit"] as const) test(`od retains complete rows on ${failure} failure`, async () => {
 const values = createCommandArguments([]);
 let stdout = "";
 const result = await createOdCommand({ limits: { maxInputBytes: 64 } }).execute({
  command: "od", args: values.args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
  stdin: (async function* () { yield Uint8Array.from({ length: 64 }, (_, i) => i); if (failure === "limit") yield Uint8Array.of(255); else throw new Error("stream failed"); })(),
  stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
  stderr: { async write() {} }, signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 1);
 assert.equal(stdout.trimEnd().split("\n").length, 4);
});

test("od validates file operands with a zero byte count", async () => {
  const result = await run(["-N", "0", "/nonexistent"], createMemoryFuseFileSystem());
  assert.notEqual(result.exitCode, 0);
});

test("od aligns printable partial rows and multiple formats", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("hello"));
  for (const [args, expected] of [
    [["-t", "x1z"], "0000000 68 65 6c 6c 6f" + " ".repeat(35) + ">hello<\n0000005\n"],
    [["-t", "x1", "-t", "c"], "0000000  68  65  6c  6c  6f\n          h   e   l   l   o\n0000005\n"],
    [["-t", "x2", "-t", "c", "--endian=little"], "0000000    6568    6c6c    006f\n          h   e   l   l   o\n0000005\n"],
  ] as const) {
    const result = await run([...args, "input"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
});


test("od aligns mixed item sizes and printable trailers on full and partial rows", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("0123456789abcdefHELLO"));
  const result = await run(["-t", "x4z", "-t", "x1z", "/input"], fs);
  assert.deepEqual(result, {
    exitCode: 0, stderr: "",
    stdout: "0000000    33323130    37363534    62613938    66656463  >0123456789abcdef<\n" +
      "        30 31 32 33 34 35 36 37 38 39 61 62 63 64 65 66  >0123456789abcdef<\n" +
      "0000020    4c4c4548    0000004f" + " ".repeat(26) + ">HELLO<\n" +
      "        48 45 4c 4c 4f" + " ".repeat(35) + ">HELLO<\n0000025\n",
  });
  const decimal = await run(["-t", "d2", "-t", "c", "/input"], fs);
  assert.deepEqual(decimal, {
    exitCode: 0, stderr: "",
    stdout: "0000000   12592   13106   13620   14134   14648   25185   25699   26213\n" +
      "          0   1   2   3   4   5   6   7   8   9   a   b   c   d   e   f\n" +
      "0000020   17736   19532      79\n          H   E   L   L   O\n0000025\n",
  });
});

for (const [width, types, fallback] of [
  [5, ["x4"], 4], [1, ["x2", "x8", "x4"], 8], [9, ["x4", "x8"], 8],
  [3, ["x2"], 2], [5, ["x2"], 2], [17, ["x2"], 2], [Number.MAX_SAFE_INTEGER, ["x4"], 4],
] as const) {
  test(`od uses format alignment ${fallback} for invalid width ${width} and ${types.join(",")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new TextEncoder().encode("0123456789abcdefHELLO"));
    const args = types.flatMap(type => ["-t", type]);
    const expected = await run([...args, `-w${fallback}`, "/input"], fs);
    assert.equal(expected.exitCode, 0, expected.stderr);
    for (const option of [`-w${width}`, `--width=${width}`]) {
      const result = await run([...args, option, "/input"], fs);
      assert.deepEqual(result, { ...expected, stderr: `od: warning: invalid width ${width}; using ${fallback} instead\n` });
    }
  });
}

test("od rejects zero width and input beyond the safe integer range", async () => {
  for (const width of [0, Number.MAX_SAFE_INTEGER + 1]) {
    const result = await run(["-tx4", `-w${width}`], createMemoryFuseFileSystem());
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
  }
});

for (const combined of [true, false]) {
  test(`od accepts more than sixteen ${combined ? "combined" : "separate"} output types`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Uint8Array.of(65));
    const args = combined ? ["-t", "x1".repeat(32)] : Array.from({ length: 32 }, () => ["-t", "x1"]).flat();
    const result = await run(["-An", ...args, "/input"], fs, Infinity);
    assert.deepEqual(result, { exitCode: 0, stdout: " 41\n".repeat(32), stderr: "" });
  });
}


test("explicit infinite input limits are accepted in both option forms", () => {
  for (const options of [{ maxInputBytes: Infinity }, { limits: { maxInputBytes: Infinity } }]) {
    assert.doesNotThrow(() => odCommands(options));
  }
});

for (const args of [["-S", "3"], ["-S3"], ["--strings"]]) {
  test(`od lists stdin strings with ${args.join(" ")}`, async () => {
    assert.deepEqual(await run(args, createMemoryFuseFileSystem(), 1024, "ab\0cdefg\0"), {
      exitCode: 0, stdout: "0000003 cdefg\n", stderr: "",
    });
  });
}

test("od requires the short string-length argument", async () => {
  assert.equal((await run(["-S"], createMemoryFuseFileSystem())).exitCode, 2);
});

for (const type of [["-tx1"], ["-t", "o2"], ["-c"], ["-a"], ["--format=x1"], ["--type", "x1"]]) {
  for (const strings of ["-S3", "--strings"]) {
    test(`od rejects ${strings} with ${type.join(" ")} before accessing input`, async () => {
      const fs = createMemoryFuseFileSystem();
      let inputAccesses = 0;
      const open = fs.open.bind(fs);
      fs.open = async (...args) => { inputAccesses++; return open(...args); };
      const getattr = fs.getattr.bind(fs);
      fs.getattr = async (...args) => { inputAccesses++; return getattr(...args); };
      for (const options of [[strings, ...type], [...type, strings]]) {
        for (const operands of [[], ["/missing"], ["-N0", "/missing"], ["-w3"]]) {
          let stdout = "";
          let stderr = "";
          const result = await createOdCommand().execute({
            command: "od", args: createCommandArguments([...options, ...operands]).args,
            cwd: "/", env: {}, fs,
            stdin: (async function* () { inputAccesses++; yield new TextEncoder().encode("abc\0def\0"); })(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            signal: new AbortController().signal,
          });
          assert.equal(result.exitCode, 2);
          assert.equal(stdout, "");
          assert.equal(stderr, "od: no type may be specified when dumping strings\n");
          assert.equal(inputAccesses, 0);
        }
      }
    });
  }
}

test("od keeps string, explicit type, and default type modes working independently", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [args, stdout] of [
    [["-S3"], "0000000 abc\n0000004 def\n"],
    [["-tx1"], "0000000 61 62 63 00 64 65 66 00\n0000010\n"],
    [[], "0000000 061141 000143 062544 000146\n0000010\n"],
  ] as const) {
    assert.deepEqual(await run([...args], fs, 1024, "abc\0def\0"), { exitCode: 0, stdout, stderr: "" });
  }
});

for (const [args, mixed] of [
  [["-S0"], "0000000 \n0000001 A\n0000003 abc\n"],
  [["-S", "0"], "0000000 \n0000001 A\n0000003 abc\n"],
  [["--strings=0"], "0000000 \n0000001 A\n0000003 abc\n"],
  [["-S1"], "0000001 A\n0000003 abc\n"],
  [["-S3"], "0000003 abc\n"],
] as const) {
  for (const chunkSize of [1, 7, 65536]) {
    test(`od string threshold ${args.join(" ")} with ${chunkSize}-byte chunks`, async () => {
      for (const [input, stdout] of [["\0A\0abc\0", mixed], ["abc\0", "0000000 abc\n"], ["abc", ""]]) {
        assert.deepEqual(await run([...args], createMemoryFuseFileSystem(), 1024, input, chunkSize), {
          exitCode: 0, stdout, stderr: "",
        });
      }
    });
  }
}

for (const args of [["-S0"], ["-S0", "-An"], ["-S0", "-j1"]]) {
  test(`od resets empty string addresses with ${args.join(" ")}`, async () => {
    const stdout = args.includes("-An") ? "\n\nA\n\n\n" :
      (args.includes("-j1") ? "" : "0000000 \n") + "0000001 \n0000002 A\n0000004 \n0000006 \n";
    assert.deepEqual(await run(args, createMemoryFuseFileSystem(), 1024, "\0\0A\0\0\x01\0", 1), {
      exitCode: 0, stdout, stderr: "",
    });
  });
}

for (const operands of [[], ["-"], ["/input"]]) {
  for (const chunkSize of [1, 7, 65536]) {
    test(`od terminates strings at the byte limit for ${JSON.stringify(operands)} with ${chunkSize}-byte chunks`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = "abc\0def\0";
      await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
      for (const [count, stdout] of [
        [0, ""], [2, ""], [3, "0000000 abc\n"], [4, "0000000 abc\n"],
        [5, "0000000 abc\n"], [7, "0000000 abc\n0000004 def\n"],
        [8, "0000000 abc\n0000004 def\n"], [20, "0000000 abc\n0000004 def\n"],
      ] as const) {
        assert.deepEqual(await run(["-S3", `-N${count}`, ...operands], fs, 1024, input, chunkSize), {
          exitCode: 0, stdout, stderr: "",
        }, `count ${count}`);
      }
      for (const input of ["abc", "abc\x01"]) {
        await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
        for (const options of [[], ["-N20"]]) {
          assert.deepEqual(await run(["-S3", ...options, ...operands], fs, 1024, input, chunkSize), {
            exitCode: 0, stdout: "", stderr: "",
          });
        }
      }
    });
  }
}

for (const [options, stdout] of [
  [[], "0000010 abc\n"], [["-An"], "abc\n"], [["-Ad"], "0000008 abc\n"],
  [["-Ax"], "000008 abc\n"],
] as const) {
  test(`od preserves skipped string addresses at the byte limit with ${options.join(" ")}`, async () => {
    assert.deepEqual(await run(["-S3", "-j8", "-N3", ...options], createMemoryFuseFileSystem(), 1024, "ignored\0abc\0", 1), {
      exitCode: 0, stdout, stderr: "",
    });
  });
}

for (const [count, stdout] of [
  [0, ""], [1, "0000000 \n"], [2, "0000000 \n0000001 \n"],
  [3, "0000000 \n0000001 \n0000002 A\n"], [4, "0000000 \n0000001 \n0000002 A\n"],
] as const) {
  test(`od zero string threshold stops at a ${count}-byte limit`, { timeout: 1000 }, async () => {
    for (const chunkSize of [1, 65536]) {
      assert.deepEqual(await run(["-S0", `-N${count}`], createMemoryFuseFileSystem(), 1024, "\0\0A\0\0", chunkSize), {
        exitCode: 0, stdout, stderr: "",
      });
    }
  });
}

for (const [operand, skip] of [["+1", 1], ["+10", 8], ["+10.", 10], ["+0xA", 10], ["+0xb", 11], ["+1b", 512]] as const) {
  for (const file of [false, true]) {
    test(`od accepts traditional offset ${operand} from ${file ? "file" : "stdin"}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = operand === "+1" ? "abc" : "a".repeat(520);
      if (file) await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
      const operands = file ? ["input"] : [];
      const expected = await run(["-j", String(skip), ...operands], fs, 1024, input);
      const result = await run([...operands, operand], fs, 1024, input);
      assert.deepEqual(result, expected);
      if (operand === "+1") assert.equal(result.stdout, "0000001 061542\n0000003\n");
    });
  }
}

for (const args of [["-An", "+1"], ["-j0", "+1"], ["-tx1", "+1"], ["-v", "+1"], ["+8"], ["+name"]]) {
  test(`od preserves filename operand with ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/" + args.at(-1), new TextEncoder().encode("abc"));
    const result = await run(args, fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.length > 0);
  });
}

for (const [args, stdout] of [
  [["-c", "f", "2"], "0000002   c   d   e   f   g   h\n0000010\n"],
  [["--traditional", "f", "4"], "0000004 063145 064147\n0000010\n"],
  [["f", "0x2"], "0000002 062143 063145 064147\n0000010\n"],
] as const) {
  test(`od handles trailing offset in ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/f", new TextEncoder().encode("abcdefgh"));
    assert.deepEqual(await run([...args], fs), { exitCode: 0, stdout, stderr: "" });
  });
}

for (const operand of ["2", "2.", "0x2", "0X2", "+2", "0b"]) {
  test(`od accepts bare file offset ${operand}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/f", new TextEncoder().encode("abcdefgh"));
    const expected = await run(["-j", operand === "0b" ? "0" : "2", "f"], fs);
    assert.deepEqual(await run(["f", operand], fs), expected);
  });
}

for (const args of [
  ["--traditional", "2"],
  ["--traditional", "-tc", "2"],
  ["-tc", "--traditional", "2"],
  ["--trad", "-tc", "-", "2"],
  ["--traditional", "-j1", "-", "2"],
]) {
  test(`od forces offset syntax with ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const expected = await run([...(args.includes("-tc") ? ["-tc"] : []), "-j2"], fs, 1024, "abcdefgh");
    assert.deepEqual(await run(args, fs, 1024, "abcdefgh"), expected);
  });
}

for (const args of [["2"], ["f", "8"], ["f", "0xno"], ["f", "2", "4"], ["-tc", "f", "2"], ["-j0", "f", "2"]]) {
  test(`od preserves numeric filenames in ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    for (const name of ["f", "2", "4", "8", "0xno"]) await writeFuseFile(fs, "/" + name, new TextEncoder().encode("ab"));
    const expected = await run(args.map(arg => arg.startsWith("-") ? arg : "./" + arg), fs);
    assert.deepEqual(await run(args, fs), expected);
  });
}

test("od rejects an overflowing trailing offset", async () => {
  const result = await run(["f", "18446744073709551616."], createMemoryFuseFileSystem());
  assert.deepEqual(result, { exitCode: 2, stdout: "", stderr: "od: number out of range '18446744073709551616.'\n" });
});

// GNU coreutils od documents the same base-0 byte-count grammar for -j, -N and -S.
for (const count of ["1G", "1T", "1TB", "1TiB", "1P", "1PB", "1PiB", "1E", "1EB", "1EiB", "0Z", "0ZiB", "0YB", "0R", "0Q", "18446744073709551615", "0xffffffffffffffff"]) {
  test(`od accepts the unsigned 64-bit byte count ${count}`, async () => {
    assert.deepEqual(await run(["-An", "-tx1", `-N${count}`], createMemoryFuseFileSystem(), 4, "abc"), {
      exitCode: 0, stdout: count.startsWith("0") && !count.startsWith("0x") ? "" : " 61 62 63\n", stderr: "",
    });
  });
}

for (const count of ["1K", "1KiB", "02000", "0x400", "+1024", " 1024", "K"]) {
  test(`od accepts string length ${count}`, async () => {
    const input = "a".repeat(1024) + "\0";
    assert.deepEqual(await run(["-An", `-S${count}`], createMemoryFuseFileSystem(), 2048, input), {
      exitCode: 0, stdout: "a".repeat(1024) + "\n", stderr: "",
    });
  });
}

for (const option of ["j", "N", "S"]) {
  test(`od rejects overflowing or malformed -${option} counts`, async () => {
    for (const count of ["18446744073709551616", "16EiB", "1Z", "1Y", "1R", "1Q", "1XB", "08"]) {
      const result = await run([`-${option}${count}`], createMemoryFuseFileSystem());
      assert.equal(result.exitCode, 2, count);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(count));
    }
  });
}

test("od preserves EOF and budget errors for large counts", async () => {
  assert.deepEqual(await run(["-j1T"], createMemoryFuseFileSystem(), 4, "abc"), {
    exitCode: 1, stdout: "", stderr: "od: cannot skip past end of input\n",
  });
  const limited = await run(["-N1T"], createMemoryFuseFileSystem(), 2, "abc");
  assert.equal(limited.exitCode, 1);
  assert.ok(limited.stderr.includes("input limit"));
});

// GNU coreutils 9.4 documents C/S/I/L for integers and F/D/L for floats.
// This package deliberately rejects long doubles instead of treating them as f8.
for (const format of ["dF", "dD", "oF", "oD", "uF", "uD", "xF", "xD", "fC", "fS", "fI", "x1fI", "fL", "f16"]) {
  test(`od rejects unsupported type ${format} before reading input`, async () => {
    let reads = 0;
    let stdout = "";
    let stderr = "";
    const result = await createOdCommand().execute({
      command: "od", args: createCommandArguments(["-t", format]).args,
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      // x86-64 GNU long double 1.0: 80-bit extended value in a 16-byte record.
      stdin: (async function* () {
        reads++;
        yield Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 128, 255, 63, 0, 0, 0, 0, 0, 0);
      })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout, stderr, reads }, {
      exitCode: 2, stdout: "", reads: 0,
      stderr: `od: unsupported type '${format}': use a, c, f4/f8 or d/o/u/x with size 1, 2, 4, or 8\n`,
    });
  });
}

test("od retains float, double, and long integer formats", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/float", Uint8Array.of(0, 0, 128, 63));
  await writeFuseFile(fs, "/double", Uint8Array.of(0, 0, 0, 0, 0, 0, 240, 63));
  await writeFuseFile(fs, "/char", Uint8Array.of(1));
  await writeFuseFile(fs, "/short", Uint8Array.of(1, 0));
  await writeFuseFile(fs, "/int", Uint8Array.of(1, 0, 0, 0));
  await writeFuseFile(fs, "/long", Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 0));
  for (const [format, file, width] of [
    ["f4", "float", 15], ["fF", "float", 15],
    ["f8", "double", 24], ["fD", "double", 24],
    ["dC", "char", 4], ["dS", "short", 6], ["dI", "int", 11], ["dL", "long", 20],
  ] as const) {
    assert.deepEqual(await run(["-An", "-t", format, file], fs), {
      exitCode: 0, stdout: " ".repeat(width) + "1\n", stderr: "",
    });
  }
});

// GNU coreutils 9.4 traditional contract: OFFSET skips input; LABEL names the
// first displayed byte and advances independently of the actual file address.
for (const operands of [["-", "0", "16"], ["0", "16"], ["input", "0", "16"]]) {
  test(`od traditional LABEL accepts ${operands.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new TextEncoder().encode("abcd"));
    assert.deepEqual(await run(["--traditional", ...operands], fs, 4, "abcd"), {
      exitCode: 0, stdout: "0000000 (0000016) 061141 062143\n0000004 (0000022)\n", stderr: "",
    });
  });
}

for (const label of ["+20", "16.", "0x10", "0X10"]) {
  test(`od traditional LABEL parses ${label} independently of OFFSET`, async () => {
    assert.deepEqual(await run(["--traditional", "-tx1", "-w2", "2", label], createMemoryFuseFileSystem(), 6, "abcdef"), {
      exitCode: 0, stdout: "0000002 (0000020) 63 64\n0000004 (0000022) 65 66\n0000006 (0000024)\n", stderr: "",
    });
  });
}

for (const [options, stdout] of [
  [["-Ad"], "0000002 (0000512) 63 64\n0000004 (0000514)\n"],
  [["-Ax"], "000002 (000200) 63 64\n000004 (000202)\n"],
  // GNU -An with LABEL retains parenthesized actual addresses in octal.
  [["-An"], "(0000002) 63 64\n(0000004)\n"],
  [["-N0"], "0000002 (0001000)\n"],
  [["-t", "o1"], "0000002 (0001000)  63  64\n                  143 144\n0000004 (0001002)\n"],
] as const) {
  test(`od traditional LABEL respects ${options.join(" ")}`, async () => {
    assert.deepEqual(await run(["--traditional", "-tx1", ...options, "-", "2", "1b"], createMemoryFuseFileSystem(), 4, "abcd"), {
      exitCode: 0, stdout, stderr: "",
    });
  });
}

test("od traditional LABEL advances across suppressed rows", async () => {
  assert.deepEqual(await run(["--traditional", "-tx1", "-w2", "0", "0"], createMemoryFuseFileSystem(), 6, "aaaaaa"), {
    exitCode: 0, stdout: "0000000 (0000000) 61 61\n*\n0000006 (0000006)\n", stderr: "",
  });
});

test("od traditional LABEL uses the start of each string", async () => {
  assert.deepEqual(await run(["--traditional", "-S3", "2", "20"], createMemoryFuseFileSystem(), 10, "xxabc\0def\0"), {
    exitCode: 0, stdout: "0000002 (0000020) abc\n0000006 (0000024) def\n", stderr: "",
  });
});

test("od traditional LABEL keeps stdin input limits", async () => {
  const result = await run(["--traditional", "0", "16"], createMemoryFuseFileSystem(), 3, "abcd");
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /input limit/u);
});

test("od traditional LABEL rejects an overflowing pseudo-address", async () => {
  assert.deepEqual(await run(["--traditional", "0", "18446744073709551616."], createMemoryFuseFileSystem()), {
    exitCode: 2, stdout: "", stderr: "od: number out of range '18446744073709551616.'\n",
  });
});

for (const suffix of ["kB", "KB"]) {
  test(`od preserves decimal kilo suffix ${suffix}`, async () => {
    const input = "a".repeat(1000) + "\0";
    assert.deepEqual(await run(["-An", `-S1${suffix}`], createMemoryFuseFileSystem(), 2048, input), {
      exitCode: 0, stdout: "a".repeat(1000) + "\n", stderr: "",
    });
  });
}

test("od treats information flags after -- as file operands", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const info of ["--help", "--version"]) {
    await writeFuseFile(fs, `/${info}`, Uint8Array.of(65));
    assert.deepEqual(await run(["-An", "-tx1", "--", info], fs), {
      exitCode: 0, stdout: " 41\n", stderr: "",
    });
  }
});

// Recorded GNU 9.12 behavior: omit a zero final address after a directory read fails.
for (const operands of [["/dir"], ["/dir", "/dir"], ["/empty", "/dir"], ["/dir", "/empty"]]) {
  test(`od omits the zero address after directory read failures: ${operands.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/dir");
    await writeFuseFile(fs, "/empty", new Uint8Array());
    const result = await run(["-tx1", ...operands], fs);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.match(/EISDIR/g)?.length, operands.filter(path => path === "/dir").length);
  });
}

for (const [args, expected, exitCode] of [
  [["-N0", "/dir"], "0000000\n", 0],
  [["-An", "/dir"], "", 1],
  [["/input", "/dir"], "0000000 41\n0000001\n", 1],
  [["/dir", "/input"], "0000000 41\n0000001\n", 1],
  [["-j1", "/input", "/dir"], "0000001\n", 1],
] as const) {
  test(`od preserves final-address behavior with a directory: ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/dir");
    await writeFuseFile(fs, "/input", Uint8Array.of(65));
    const result = await run(["-tx1", ...args], fs);
    assert.equal(result.exitCode, exitCode);
    assert.equal(result.stdout, expected);
    if (exitCode) assert.match(result.stderr, /EISDIR/);
    else assert.equal(result.stderr, "");
  });
}

// Recorded GNU od behavior: failed opens are not successfully opened empty inputs.
for (const args of [["/missing"], ["/missing", "/also-missing"], ["-w", "8"], ["--width", "8"], ["-tx1", "+3"]]) {
  test(`od omits the final address when every input fails: ${args.join(" ")}`, async () => {
    const result = await run(args, createMemoryFuseFileSystem(), 1024, "unused stdin");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /ENOENT/);
  });
}

for (const operands of [["/empty"], ["/missing", "/empty"], ["/empty", "/missing"], [], ["-"], ["/missing", "-"], ["-", "/missing"]]) {
  test(`od retains the final address for empty input: ${operands.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/empty", new Uint8Array());
    const result = await run(operands, fs);
    assert.equal(result.exitCode, operands.includes("/missing") ? 1 : 0);
    assert.equal(result.stdout, "0000000\n");
    if (operands.includes("/missing")) assert.match(result.stderr, /ENOENT/);
    else assert.equal(result.stderr, "");
  });
}
