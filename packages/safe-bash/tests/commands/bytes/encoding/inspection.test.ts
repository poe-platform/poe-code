import { linkFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/index.js";
import { agentCommands } from "../../../../src/plugins/index.js";
import { allBytes, run, sliced } from "./helpers.js";

for (const [flag, type, input, value, width, end] of [
  ["a", "a", Uint8Array.of(65, 10), "  A  nl", 0, "0000002"],
  ["f", "f4", Uint8Array.of(0, 0, 128, 63), "1", 15, "0000004"],
  ["i", "d4", Uint8Array.of(1, 0, 0, 0), "1", 11, "0000004"],
  ["l", "d8", Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 0), "1", 20, "0000010"],
] as const) test(`od: issue 310 -${flag} alias and explicit type through Shell`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    for (const option of [`-${flag}`, `-t${type}`]) {
      const actual = await shell.exec(`od ${option} input`);
      assert.equal(actual.exitCode, 0, actual.stderr);
      assert.equal(actual.stderr, "");
      assert.equal(actual.stdout, `0000000 ${value.padStart(width)}\n${end}\n`);
    }
  } finally { await shell.dispose(); }
});

test("od: named characters mask parity bits and name ASCII controls", async () => {
  const actual = await run("od", ["-An", "-a"], sliced(Uint8Array.of(0, 7, 9, 10, 13, 32, 127, 128, 193, 255)));
  assert.equal(actual.exitCode, 0, actual.stderr);
  assert.equal(actual.stdout, " nul bel  ht  nl  cr  sp del nul   A del\n");
});

test("od: floating point endian, partial groups and special values", async () => {
  const actual = await run("od", ["-An", "-tf4", "--endian=big"], sliced(Uint8Array.of(63, 192, 0, 0, 128, 0, 0, 0, 127, 128, 0, 0, 127, 192, 0, 0)));
  assert.equal(actual.exitCode, 0, actual.stderr);
  assert.equal(actual.stdout, [1.5, "-0", "inf", "nan"].map(value => ` ${String(value).padStart(15)}`).join("") + "\n");
  assert.equal((await run("od", ["-An", "-tf8", "--endian=big"], Uint8Array.of(63, 240))).stdout, ` ${"1".padStart(24)}\n`);
  for (const [flag, size, width] of [["i", 4, 11], ["l", 8, 20]] as const) {
    assert.equal((await run("od", ["-An", `-${flag}`], new Uint8Array(size).fill(255))).stdout, ` ${"-1".padStart(width)}\n`);
  }
});

test("od: GNU float formatting keeps fixed notation below its significant-digit threshold", async () => {
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  [1000, 100000, 1000000, 1 / 3].forEach((value, index) => view.setFloat32(index * 4, value, true));
  const actual = await run("od", ["-An", "-f"], sliced(bytes));
  assert.equal(actual.stdout, ["1000", "100000", "1e+06", "0.33333334"].map(value => ` ${value.padStart(15)}`).join("") + "\n");
});

test("od: issue 228 NUL-terminated strings from a file", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("abc\0def\0"));
  const result = await run("od", ["--strings=3", "input"], "", { fs: fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0000000 abc\n0000004 def\n");
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    const actual = await shell.exec("od --strings=3 input");
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(actual.stdout, result.stdout);
    assert.equal(actual.stderr, "");
  } finally {
    await shell.dispose();
  }
});

test("od: strings span chunks, require NUL and respect byte ranges", async () => {
  for (const args of [["--strings"], ["-S", "3"], ["-S3"]]) {
    const result = await run("od", args, sliced(Buffer.from("ab\0abc\0\xffdef\0tail")));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "0000003 abc\n0000011 def\n");
  }
  const ranged = await run("od", ["--strings=2", "-Ax", "-j2", "-N7"], sliced(Buffer.from("xxab\0cde\0tail"), 2));
  assert.equal(ranged.exitCode, 0, ranged.stderr);
  assert.equal(ranged.stdout, "000002 ab\n000005 cde\n");
  assert.equal((await run("od", ["-S3", "-An"], "abc\0abc\0")).stdout, "abc\nabc\n");
  assert.equal((await run("od", ["-S3", "-N3"], "abc\0")).stdout, "");
  for (const value of ["0", "bad", "-1"]) assert.equal((await run("od", [`--strings=${value}`], "abc\0")).exitCode, 2);
});

test("xxd: exact normal/plain formats and uppercase", async () => {
  assert.equal((await run("xxd", [], "hello\n")).stdout, "00000000: 6865 6c6c 6f0a                           hello.\n");
  assert.equal((await run("xxd", ["-c4", "-g1"], "hello")).stdout, "00000000: 68 65 6c 6c  hell\n00000004: 6f           o\n");
  assert.equal((await run("xxd", ["-p", "-c2", "-u"], Uint8Array.of(0, 255, 128))).stdout, "00FF\n80\n");
  assert.equal((await run("xxd", ["-p", "-c0"], "abc")).stdout, "616263\n");
  for (const args of [["-c0"], ["-c0", "-c16"]]) {
    const result = await run("xxd", args, "abc");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "00000000: 6162 63                                  abc\n");
  }
  assert.equal((await run("xxd", [], "")).stdout, "");
});

test("xxd: all byte roundtrips, columns and groups", async () => {
  for (const columns of [1, 3, 16, 31, 256]) for (const group of [0, 1, 2, 4]) {
    const encoded = await run("xxd", ["-c", String(columns), "-g", String(group)], sliced(allBytes, 3));
    const decoded = await run("xxd", ["-r", "-c", String(columns)], sliced(encoded.bytes, 7));
    assert.equal(decoded.exitCode, 0, `${columns}/${group}: ${decoded.stderr}`);
    assert.deepEqual(decoded.bytes, Buffer.from(allBytes));
  }
  const plain = await run("xxd", ["-p"], sliced(allBytes));
  assert.equal(plain.stdout.split("\n")[0]!.length, 60);
  assert.deepEqual((await run("xxd", ["-r", "-p"], sliced(plain.bytes))).bytes, Buffer.from(allBytes));
});

test("xxd: skip, count, displayed offsets", async () => {
  assert.equal((await run("xxd", ["-s0x2", "-l2", "-g0", "-c2", "-o010"], "abcdef")).stdout, "0000000a: 6364  cd\n");
  assert.equal((await run("xxd", ["-d", "-s2", "-l1", "-c1"], "abc")).stdout, "00000002: 63  c\n");
  assert.equal((await run("xxd", ["-l0"], "abc")).stdout, "");
  for (const args of [["-s4"], ["-s4", "-"]]) {
    const result = await run("xxd", args, "abc");
    assert.equal(result.exitCode, 4);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "xxd: Sorry, cannot seek.\n");
  }
});

test("xxd: issue 420 native reverse lexical inputs across chunk boundaries", async () => {
  for (const [args, input, expected] of [
    [["-r"], "00000000: 7879 xy\n", "xy"],
    [["-r", "-p"], "787", "x"],
    [["-r", "-p"], "78#comment\n79", "xy"],
    [["-r", "-p"], "7#8", ""],
    [["-r", "-p"], "7 \n8", "x"],
    [["-r", "-p"], "0g", ""],
    [["-r", "-p"], "ff:aa", "\xff\xaa"],
    [["-r", "-p"], "00 1", "\0"],
    [["-r", "-p"], "💥", ""],
  ] as const) {
    const actual = await run("xxd", args, sliced(Buffer.from(input)));
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.deepEqual(actual.bytes, Buffer.from(expected, "latin1"));
    assert.equal(actual.stderr, "");
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from(input));
    const shell = new Shell({ fs: fs }).use(agentCommands());
    try {
      const result = await shell.exec(`xxd ${args.join(" ")} input`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from(expected, "latin1"));
      assert.equal(result.stderr, "");
    } finally { await shell.dispose(); }
  }
});

test("xxd: normal reversal validates addresses and data", async () => {
  assert.equal((await run("xxd", ["-rp"], " 61\t62\r\n63 ")).stdout, "abc");
  for (const text of ["garbage", "00000000: 6g", "00000000: 61\n00000000: 62", "00000000: 6", "x".repeat(4097)]) {
    assert.equal((await run("xxd", ["-r"], text)).exitCode, 1, text.slice(0, 30));
  }
  assert.deepEqual((await run("xxd", ["-r"], "00000001: 61")).bytes, Buffer.from([0, 97]));
  const partial = await run("xxd", ["-r"], "00000000: 61\n00000001: zz\n");
  assert.equal(partial.exitCode, 1);
  assert.equal(partial.stdout, "a");
});

test("xxd: unsupported flags preserve every VFS file", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("original"));
  await writeFuseFile(fs, "/output", Buffer.from("preserved"));
  await symlinkFusePath(fs, "/input", "/alias");
  await linkFusePath(fs, "/input", "/hardlink");
  for (const args of [["-s-1"], ["-c-1"], ["-r", "-l1"], ["-r", "-d"], ["-lbad", "-l1"], ["-wat"], ["input", "-", "extra"]]) {
    assert.equal((await run("xxd", args, "!!", { fs: fs })).exitCode, 2, args.join(" "));
  }
  assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "original");
  assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "preserved");
  assert.equal((await run("xxd", ["-p", "input", "-"], "", { fs: fs })).stdout, "6f726967696e616c\n");
});

test("xxd: output operands roundtrip sparse addresses and reverse seeks through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("AB"));
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    for (const command of ["xxd input encoded", "xxd -r -s4 encoded output"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output")), Buffer.from([0, 0, 0, 0, 65, 66]));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), Buffer.from("AB"));
  } finally { await shell.dispose(); }
});

test("od: byte formats, addresses, escapes and stable little endian", async () => {
  assert.equal((await run("od", ["-An", "-tx1"], Uint8Array.of(0, 15, 255))).stdout, " 00 0f ff\n");
  assert.equal((await run("od", ["-Ad", "-tu1"], Uint8Array.of(0, 15, 255))).stdout, "0000000   0  15 255\n0000003\n");
  assert.equal((await run("od", ["-Ax", "-b"], Uint8Array.of(0, 15, 255))).stdout, "000000 000 017 377\n000003\n");
  assert.equal((await run("od", ["-An", "-td1"], Uint8Array.of(0, 127, 128, 255))).stdout, "    0  127 -128   -1\n");
  assert.equal((await run("od", ["-An", "-c"], Uint8Array.of(0, 9, 10, 65, 255))).stdout, "  \\0  \\t  \\n   A 377\n");
  assert.equal((await run("od", [], Uint8Array.of(1, 2, 3))).stdout, "0000000 001001 000003\n0000003\n");
  assert.equal((await run("od", ["-An", "-tx2", "--endian=big"], Uint8Array.of(1, 2, 3))).stdout, " 0102 0300\n");
});

test("od: GNU 9.4 Linux release 33395024288 hexadecimal address regression", async () => {
  const expected = Buffer.from([
    "000000 0100 0302 0504 0706 0908 0b0a 0d0c 0f0e",
    "000010 1110 1312 1514 1716 1918 1b1a 1d1c 1f1e",
    "000020 2120 2322 2524 2726 2928 2b2a 2d2c 2f2e",
    "000030 3130 3332 3534 3736 3938 3b3a 3d3c 3f3e",
    "000040 4140 4342 4544 4746 4948 4b4a 4d4c 4f4e",
    "000050 5150 5352 5554 5756 5958 5b5a 5d5c 5f5e",
    "000060 6160 6362 6564 6766 6968 6b6a 6d6c 6f6e",
    "000070 7170 7372 7574 7776 7978 7b7a 7d7c 7f7e",
    "000080 8180 8382 8584 8786 8988 8b8a 8d8c 8f8e",
    "000090 9190 9392 9594 9796 9998 9b9a 9d9c 9f9e",
    "0000a0 a1a0 a3a2 a5a4 a7a6 a9a8 abaa adac afae",
    "0000b0 b1b0 b3b2 b5b4 b7b6 b9b8 bbba bdbc bfbe",
    "0000c0 c1c0 c3c2 c5c4 c7c6 c9c8 cbca cdcc cfce",
    "0000d0 d1d0 d3d2 d5d4 d7d6 d9d8 dbda dddc dfde",
    "0000e0 e1e0 e3e2 e5e4 e7e6 e9e8 ebea edec efee",
    "0000f0 f1f0 f3f2 f5f4 f7f6 f9f8 fbfa fdfc fffe",
    "000100",
    "",
  ].join("\n"));
  for (const width of [1, 3, 17, 256]) {
    const actual = await run("od", ["-Ax", "-tx2"], sliced(allBytes, width));
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.deepEqual(actual.bytes, expected, `input chunks of ${width} bytes`);
  }
});

for (const [radix, zero, first, second, terminal] of [
  ["default", "0000000", "0000017", "0000021", "0000023"],
  ["o", "0000000", "0000017", "0000021", "0000023"],
  ["d", "0000000", "0000015", "0000017", "0000019"],
  ["x", "000000", "00000f", "000011", "000013"],
  ["n", "", "", "", ""],
] as const) test(`od: ${radix} address width, skipped rows and empty input`, async () => {
  const args = radix === "default" ? [] : [`-A${radix}`];
  const empty = await run("od", args);
  assert.equal(empty.exitCode, 0, empty.stderr);
  assert.equal(empty.stdout, zero ? `${zero}\n` : "");
  const zeroCount = await run("od", [...args, "-N0"], { [Symbol.asyncIterator]() { throw new Error("zero count must not read"); } });
  assert.equal(zeroCount.exitCode, 0, zeroCount.stderr);
  assert.equal(zeroCount.stdout, empty.stdout);
  const skipped = await run("od", [...args, "-tx1", "-j15", "-N4", "-w2"], sliced(allBytes, 3));
  assert.equal(skipped.exitCode, 0, skipped.stderr);
  assert.equal(skipped.stdout, `${first} 0f 10\n${second} 11 12\n${terminal ? `${terminal}\n` : ""}`);
  const multiple = await run("od", [...args, "-to1", "-tu1", "-j15", "-N2", "-w2"], allBytes);
  assert.equal(multiple.exitCode, 0, multiple.stderr);
  assert.equal(multiple.stdout, `${first} 017 020\n${" ".repeat(first.length)}  15  16\n${second ? `${second}\n` : ""}`);
});

test("od: hexadecimal addresses preserve duplicate suppression and file continuity", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first", Uint8Array.of(1, 2, 1));
  await writeFuseFile(fs, "/second", Uint8Array.of(2, 3, 4));
  for (const [flags, expected] of [
    [[], "000000 01 02\n*\n000006 03 04\n000008\n"],
    [["-v"], "000000 01 02\n000002 01 02\n000004 01 02\n000006 03 04\n000008\n"],
  ] as const) {
    const actual = await run("od", ["-Ax", "-tx1", "-w2", ...flags, "first", "-", "second"], sliced(Uint8Array.of(2, 1)), { fs: fs });
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(actual.stdout, expected);
  }
});

for (const [radix, skip, first, second, terminal] of [
  ["o", 0x1fffff, "7777777", "10000000", "10000001"],
  ["d", 9999999, "9999999", "10000000", "10000001"],
  ["x", 0xffffff, "ffffff", "1000000", "1000001"],
] as const) test(`od: ${radix} addresses grow beyond their minimum width`, async () => {
  const input = { async *[Symbol.asyncIterator]() {
    const chunk = new Uint8Array(8192);
    for (let remaining = skip; remaining > 0; remaining -= chunk.length) yield chunk.subarray(0, Math.min(remaining, chunk.length));
    yield Uint8Array.of(1, 2);
  } };
  const actual = await run("od", [`-A${radix}`, "-tx1", "-w1", `-j${skip}`, "-N2"], input);
  assert.equal(actual.exitCode, 0, actual.stderr);
  assert.equal(actual.stdout, `${first} 01\n${second} 02\n${terminal}\n`);
});

test("od: concatenate files, skip/count and suppress duplicates", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first", Uint8Array.of(1, 2));
  await writeFuseFile(fs, "/second", Uint8Array.of(3, 4));
  assert.equal((await run("od", ["-An", "-tx1", "-j1", "-N2", "first", "second"], "", { fs: fs })).stdout, " 02 03\n");
  assert.equal((await run("od", ["-An", "-tx1", "first", "-", "second"], Uint8Array.of(9), { fs: fs })).stdout, " 01 02 09 03 04\n");
  assert.equal((await run("od", ["-j5", "first", "second"], "", { fs: fs })).exitCode, 1);
  assert.equal((await run("od", ["-An", "-tx1", "-w2"], new Uint8Array(6))).stdout, " 00 00\n*\n");
  assert.equal((await run("od", ["-An", "-tx1", "-w2", "-v"], new Uint8Array(6))).stdout, " 00 00\n 00 00\n 00 00\n");
  assert.equal((await run("od", ["-N0"], "abc")).stdout, "0000000\n");
});

test("od: multiple types preserve order and reject unknown encodings", async () => {
  assert.equal((await run("od", ["-An", "-tx1u1"], Uint8Array.of(15))).stdout, "  0f\n  15\n");
  assert.equal((await run("od", ["-An", "-b", "-tx1"], Uint8Array.of(15))).stdout, " 017\n  0f\n");
  for (const args of [["-tf2"], ["-ta2"], ["-tx3"], ["-Aq"], ["-Aq", "-An"], ["--endian=middle"], ["--endian=middle", "--endian=big"], ["-e", "big"], ["-j-1"], ["-N08"], ["-w0"], ["-w0", "-w16"], ["--type="], ["-j9007199254740992"]]) {
    assert.equal((await run("od", args)).exitCode, 2, args.join(" "));
  }
});

test("od: incompatible widths use type alignment and repeated widths use the last value", async () => {
  const bytes = Uint8Array.of(1, 2, 3, 4, 5);
  const result = await run("od", ["-An", "--endian=little", "-w3", "-tx2"], bytes);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, " 0201\n 0403\n 0005\n");
  assert.equal(result.stderr, "od: warning: invalid width 3; using 2 instead\n");
  for (const width of [3, 4097]) {
    const repeated = await run("od", ["-An", "--endian=little", `-w${width}`, "-w16", "-tx2"], bytes);
    assert.equal(repeated.exitCode, 0);
    assert.equal(repeated.stdout, " 0201 0403 0005\n");
    assert.equal(repeated.stderr, "");
  }
});

test("operands: -- protects literal option-like filenames and aliases", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/-plain", Buffer.from("a"));
  await writeFuseFile(fs, "/-b", Buffer.from("b"));
  assert.equal((await run("xxd", ["-p", "--", "-plain"], "", { fs: fs })).stdout, "61\n");
  assert.equal((await run("od", ["-An", "-tx1", "--", "-b"], "", { fs: fs })).stdout, " 62\n");
  assert.equal((await run("base64", ["-w0", "--", "-b"], "", { fs: fs })).stdout, "Yg==");
});

test("od: full-width integer formats and zero padding", async () => {
  const bytes = Uint8Array.of(255, 255, 255, 255, 255, 255, 255, 255);
  assert.equal((await run("od", ["-An", "-tu8"], bytes)).stdout, " 18446744073709551615\n");
  assert.equal((await run("od", ["-An", "-td8"], bytes)).stdout, "                   -1\n");
  assert.equal((await run("od", ["-An", "-tx4"], Uint8Array.of(1, 2, 3))).stdout, " 00030201\n");
  assert.equal((await run("od", ["-An", "-to2", "--endian=big"], Uint8Array.of(1))).stdout, " 000400\n");
});

test("od: skip/count numeric bases, suffixes and literal numeric filenames", async () => {
  const input = new Uint8Array(1028).fill(1);
  input.set([17, 18, 19, 20], 1024);
  for (const skip of ["1024", "02000", "0x400", "2b", "1k", "K", "1KiB"]) {
    const result = await run("od", ["--address-radix=n", "--type=x1", `--skip-bytes=${skip}`, "--read-bytes=0x2"], input);
    assert.equal(result.stdout, " 11 12\n", `${skip}: ${result.stderr}`);
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/123", Uint8Array.of(1));
  await writeFuseFile(fs, "/+10", Uint8Array.of(2));
  assert.equal((await run("od", ["-An", "-tx1", "123", "+10"], "", { fs: fs })).stdout, " 01 02\n");
});

test("options: every supplied value validates before input is read", async () => {
  const cases: readonly [string, readonly string[]][] = [
    ["base64", ["--wrap=bad", "--wrap=0"]],
    ["base32", ["-d", "-w-1", "-w0"]],
    ["xxd", ["-c9007199254740992", "-c16"]],
    ["xxd", ["-c-1", "-c16"]],
    ["xxd", ["-p", "-c-1", "-c0"]],
    ["xxd", ["-g-1", "-g0"]],
    ["xxd", ["-sbad", "-s0"]],
    ["xxd", ["-l-1", "-l0"]],
    ["xxd", ["-o9007199254740992", "-o0"]],
    ["od", ["--address-radix=q", "-An"]],
    ["od", ["--endian=middle", "--endian=little"]],
    ["od", ["-w0", "-w16"]],
    ["od", ["-jbad", "-j0"]],
    ["od", ["-N08", "-N0"]],
    ["od", ["-tbad", "-tx1"]],
  ];
  for (const [name, args] of cases) {
    let read = false;
    const result = await run(name, args, { async *[Symbol.asyncIterator]() { read = true; yield Uint8Array.of(1); } });
    assert.equal(result.exitCode, 2, `${name} ${args.join(" ")}: ${result.stderr}`);
    assert.equal(result.stdout, "");
    assert.equal(read, false);
  }
});

test("options: valid scalar repeats retain the last value", async () => {
  for (const name of ["base64", "base32"]) {
    assert.deepEqual((await run(name, ["-w1", "--wrap=0"], allBytes)).bytes, (await run(name, ["-w0"], allBytes)).bytes);
  }
  const xxdArgs = ["-c1", "-c4", "-g0", "-g1", "-s1", "-s2", "-l1", "-l2", "-o1", "-o2"];
  assert.deepEqual((await run("xxd", xxdArgs, allBytes)).bytes, (await run("xxd", ["-c4", "-g1", "-s2", "-l2", "-o2"], allBytes)).bytes);
  const odArgs = ["-Ad", "-An", "--endian=big", "--endian=little", "-w2", "-w4", "-j1", "-j2", "-N1", "-N2", "-tx2"];
  assert.deepEqual((await run("od", odArgs, allBytes)).bytes, (await run("od", ["-An", "-w4", "-j2", "-N2", "-tx2"], allBytes)).bytes);
  for (const width of [3, 4097]) {
    const result = await run("od", ["-An", `-w${width}`, "-w16", "-tx2"], Uint8Array.of(1, 2, 3, 4));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, " 0201 0403\n");
    assert.equal(result.stderr, "");
  }
});

test("od: misaligned widths warn and use the selected format alignment", async () => {
  for (const width of [3, 5]) {
    const result = await run("od", ["-An", `-w${width}`, "-tx2"], Uint8Array.of(1, 2, 3, 4));
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, " 0201\n 0403\n");
    assert.equal(result.stderr, `od: warning: invalid width ${width}; using 2 instead\n`);
  }
});

for (const { name, args, input, expected } of [
  {
    name: "hexadecimal initial and final addresses",
    args: ["-Ax", "-tx1"],
    input: Uint8Array.of(1, 2),
    expected: "000000 01 02\n000002\n"
  },
  {
    name: "hexadecimal nonzero skip",
    args: ["-Ax", "-tx1", "-j10", "-N2"],
    input: allBytes,
    expected: "00000a 0a 0b\n00000c\n"
  },
  {
    name: "hexadecimal multiline partial row",
    args: ["-Ax", "-tx1", "-w2"],
    input: Uint8Array.of(1, 2, 3),
    expected: "000000 01 02\n000002 03\n000003\n"
  },
  {
    name: "hexadecimal multiple-format continuation alignment",
    args: ["-Ax", "-tx1u1", "-w2"],
    input: Uint8Array.of(15, 16, 17),
    expected: "000000  0f  10\n        15  16\n000002  11\n        17\n000003\n"
  },
  {
    name: "hexadecimal duplicate suppression and resumed row",
    args: ["-Ax", "-tx1", "-w2"],
    input: Uint8Array.of(1, 2, 1, 2, 1, 2, 3, 4),
    expected: "000000 01 02\n*\n000006 03 04\n000008\n"
  },
  {
    name: "hexadecimal final address after suppressed rows",
    args: ["-Ax", "-tx1", "-w2"],
    input: new Uint8Array(6),
    expected: "000000 00 00\n*\n000006\n"
  },
  {
    name: "hexadecimal verbose duplicate rows",
    args: ["-Ax", "-tx1", "-w2", "-v"],
    input: new Uint8Array(4),
    expected: "000000 00 00\n000002 00 00\n000004\n"
  },
  {
    name: "hexadecimal address with zero requested bytes",
    args: ["-Ax", "-N0"],
    input: "abc",
    expected: "000000\n"
  },
  {
    name: "decimal retains seven digits and decimal offsets",
    args: ["-Ad", "-tx1", "-j10", "-N2"],
    input: allBytes,
    expected: "0000010 0a 0b\n0000012\n"
  },
  {
    name: "octal retains seven digits and octal offsets",
    args: ["-Ao", "-tx1", "-j10", "-N2"],
    input: allBytes,
    expected: "0000012 0a 0b\n0000014\n"
  },
  {
    name: "default octal retains seven digits",
    args: ["-tx1", "-w2"],
    input: Uint8Array.of(1, 2, 3),
    expected: "0000000 01 02\n0000002 03\n0000003\n"
  },
  {
    name: "no address retains multiple-format rows without a final offset",
    args: ["-An", "-tx1u1", "-w2"],
    input: Uint8Array.of(15, 16, 17),
    expected: "  0f  10\n  15  16\n  11\n  17\n"
  }
])
  test(`od: address width - ${name}`, async () => {
    const result = await run("od", args, input);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });

test("xxd: binary, include and little-endian issue 160 file reproductions", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("AB"));
  for (const [args, expected] of [
    [["-b", "input"], "00000000: 01000001 01000010                                      AB\n"],
    [["-i", "input"], "unsigned char input[] = {\n  0x41, 0x42\n};\nunsigned int input_len = 2;\n"],
  ] as const) {
    const result = await run("xxd", args, "", { fs: fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
  await writeFuseFile(fs, "/input", Buffer.from("ABCD"));
  const result = await run("xxd", ["-e", "input"], "", { fs: fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "00000000: 44434241                             ABCD\n");
});

test("xxd: new modes preserve chunked bytes, partial groups and include row separators", async () => {
  assert.equal((await run("xxd", ["-b", "-c4", "-g2"], sliced(Buffer.from("ABCDE")))).stdout,
    "00000000: 0100000101000010 0100001101000100  ABCD\n00000004: 01000101                           E\n");
  assert.equal((await run("xxd", ["-e", "-c5"], sliced(Buffer.from("ABCDE")))).stdout,
    "00000000: 44434241       45  ABCDE\n");
  assert.equal((await run("xxd", ["-i", "-c2", "-u"], sliced(Uint8Array.of(0, 255, 128)))).stdout,
    "  0X00, 0XFF,\n  0X80\n");
  assert.equal((await run("xxd", ["-i", "-n", "9-a/b"], "")).stdout,
    "unsigned char __9_a_b[] = {\n};\nunsigned int __9_a_b_len = 0;\n");
});


test("xxd: new mode aliases, byte range and invalid grouping", async () => {
  for (const [short, alias] of [["-b", "-bits"], ["-i", "-include"]]) {
    const expected = await run("xxd", [short!, "-s1", "-l2"], allBytes);
    const actual = await run("xxd", [alias!, "-s1", "-l2"], sliced(allBytes, 7));
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(actual.stdout, expected.stdout);
  }
  for (const args of [["-b", "-i"], ["-e", "-g3"], ["-e", "-b"], ["-p", "-i"], ["-r", "-e"]]) {
    assert.equal((await run("xxd", args, "AB")).exitCode, 2);
  }
  assert.equal((await run("xxd", ["-i"], "")).stdout, "");
  assert.equal((await run("xxd", ["-e", "-c2", "-g2", "-u"], Uint8Array.of(0, 255, 128))).stdout,
    "00000000: FF00  ..\n00000002:   80  .\n");
});

for (const args of [["-S5"], ["--strings=5"], ["-vS5"]]) test(`od: issue 928 string length ${args.join(" ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("abc\0defgh\0"));
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    const result = await shell.exec(`od ${args.join(" ")} /input`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "0000004 defgh\n");
  } finally { await shell.dispose(); }
});

for (const option of ["-S3", "-vS3", "--strings"]) test(`od: ${option} keeps a following number as a filename`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/5", Buffer.from("abc\0defgh\0"));
  const shell = new Shell({ fs: fs }).use(agentCommands());
  try {
    const result = await shell.exec(`od ${option} 5`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "0000000 abc\n0000004 defgh\n");
  } finally { await shell.dispose(); }
});

for (let control = 7; control <= 13; control++) test(`od: issue 928 control byte ${control} resets strings`, async () => {
  const input = Buffer.concat([Buffer.from("abc"), Buffer.from([control]), Buffer.from("de\0xyz\0")]);
  for (const args of [["-S", "3"], ["--strings"], ["-An", "-S3"]]) {
    const result = await run("od", args, sliced(input));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, args.includes("-An") ? "xyz\n" : "0000007 xyz\n");
  }
});

for (const [group, hex] of [
  [1, "30 31 32 33 34 35 36 37 38 39 61 62 63 64 65 66"],
  [2, "3130 3332 3534 3736 3938 6261 6463 6665"],
  [4, "33323130 37363534 62613938 66656463"],
  [8, "3736353433323130 6665646362613938"],
  [16, "66656463626139383736353433323130"],
] as const) test(`xxd: issue 928 little-endian spacing with group ${group}`, async () => {
  const result = await run("xxd", ["-e", `-g${group}`], sliced(Buffer.from("0123456789abcdef")));
  assert.equal(result.exitCode, 0, result.stderr);
  // xxd 2025-08-24 aligns the character column with a two-space separator.
  assert.equal(result.stdout, `00000000: ${hex}  0123456789abcdef\n`);
});


test("encoding: explicit widths and groups have no implicit quota", async () => {
  const input = new Uint8Array(5000).fill(65);
  for (const args of [["-c5000", "-g512"], ["-p", "-c5000"]]) {
    const encoded = await run("xxd", args, sliced(input, 2000));
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    const decoded = await run("xxd", args.includes("-p") ? ["-rp"] : ["-r", "-c5000"], sliced(encoded.bytes, 1000));
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.deepEqual(decoded.bytes, Buffer.from(input));
  }
  const od = await run("od", ["-An", "-tx1", "-w5000"], input);
  assert.equal(od.exitCode, 0, od.stderr);
  assert.equal(od.stdout, " 41".repeat(input.length) + "\n");
});

test("xxd: reverse lines accept long ignored trailers", async () => {
  const result = await run("xxd", ["-r"], sliced(Buffer.from("00000000: 61  " + "x".repeat(5000) + "\n"), 1000));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a");
});

test("od: output type selections have no implicit quota", async () => {
  const result = await run("od", ["-An", ...Array(17).fill("-tx1")], Uint8Array.of(65));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, " 41\n".repeat(17));
});

test("od: supports size-less/symbolic -t types, z printable suffix, optional -w, and uppercase aliases", async () => {
  assert.equal((await run("od", ["-An", "-tf"], Uint8Array.of(0, 0, 0, 0, 0, 0, 240, 63))).stdout, ` ${"1".padStart(24)}\n`);
  assert.equal((await run("od", ["-An", "-t", "xC"], "AB")).stdout, " 41 42\n");
  assert.equal((await run("od", ["-An", "-tx1z"], "AB")).stdout, " 41 42                                            >AB<\n");
  assert.equal((await run("od", ["-An", "-t", "x"], "ABCD")).stdout, " 44434241\n");
  assert.equal((await run("od", ["-An", "-X"], "ABCD")).stdout, " 44434241\n");
  assert.equal((await run("od", ["-An", "-tx1", "-w"], "ABCD")).stdout, " 41 42 43 44\n");
});
