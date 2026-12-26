import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createStringsCommand, type StringsLimits } from "./index.js";

// GNU strings 2.42 recordings; section selection also checked against BFD 2.44
// coffcode.h: code and non-debug initialized data are allocated and loadable.
function coff(target = "pe-x86-64", debugSize = 32) {
  const image = target.startsWith("pei-"), big = target === "pe-bigobj-x86-64";
  const machine = target.endsWith("i386") ? 0x14c : 0x8664;
  const optional = image ? machine === 0x14c ? 224 : 240 : 0;
  const header = image ? 132 : 0, table = header + (big ? 56 : 20) + optional;
  const data = table + 6 * 40, bytes = new Uint8Array(data + 5 * 32 + debugSize), view = new DataView(bytes.buffer);
  if (image) {
    bytes.set([77, 90]); view.setUint32(60, 128, true); bytes.set([80, 69, 0, 0], 128);
    view.setUint16(header + 20, machine === 0x14c ? 0x10b : 0x20b, true);
    view.setUint32(header + 52, 4096, true); view.setUint32(header + 56, 512, true);
  }
  if (big) {
    view.setUint16(2, 0xffff, true); view.setUint16(4, 2, true); view.setUint16(6, machine, true);
    bytes.set([0xc7, 0xa1, 0xba, 0xd1, 0xee, 0xba, 0xa9, 0x4b, 0xaf, 0x20, 0xfa, 0xf6, 0x6a, 0xa4, 0xdc, 0xb8], 12);
    view.setUint32(44, 6, true);
  } else {
    view.setUint16(header, machine, true); view.setUint16(header + 2, 6, true);
    view.setUint16(header + 16, optional, true); view.setUint16(header + 18, image ? 2 : 0, true);
  }
  let offset = data;
  for (const [index, [name, flags]] of ([
    [".data", 0xc0000040], [".text", 0x60000020], [".debug", 0x42000040],
    [".bss", 0xc0000080], [".other", 0x42000040], [".remove", 0x40000840],
  ] as const).entries()) {
    const at = table + 40 * index, length = index === 2 ? debugSize : 32;
    bytes.set(new TextEncoder().encode(name), at);
    view.setUint32(at + 8, length, true); view.setUint32(at + 12, image ? 4096 * (index + 1) : 0, true);
    view.setUint32(at + 16, length, true); view.setUint32(at + 20, offset, true); view.setUint32(at + 36, flags, true);
    bytes.set(new TextEncoder().encode(`${name} payload\0`), offset); offset += length;
  }
  return { bytes, table, data };
}

async function run(bytes: Uint8Array, args: string[] = ["-d"], limits: Partial<StringsLimits> = {}, sequential = false) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", bytes);
  const reads: { offset: number; length: number }[] = [];
  const read = fs.read.bind(fs), release = fs.release.bind(fs);
  let releases = 0;
  fs.read = async (...args) => { const bytes = await read(...args); reads.push({ offset: Number(args[2]), length: bytes.length }); return bytes; };
  fs.release = async (...args) => { releases++; await release(...args); };
  if (sequential) fs.fileInfo = async () => ({ seekable: false });
  let stdout = "", stderr = "";
  const result = await createStringsCommand({ limits }).execute({
    command: "strings", args: createCommandArguments([...args, "/input"]).args, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  const measured = { reads: [...reads], releases };
  assert.deepEqual(await readFuseFile(fs, "/input", { maxBytes: bytes.length }), bytes);
  return { result: { ...result, stdout, stderr }, ...measured };
}

// GNU objcopy/strings 2.42 recordings. Each object starts as binary input
// ("ONLY_DEBUG_MARKER\0", or 18 zero bytes for nonprintable), converted with
// -I binary -B i386[:x86-64] -O <target>. Debug objects additionally use
// --rename-section .data=.debug_info,contents,readonly,debug.
const emptySelectionFixtures: { target: string; kind: string; base64: string; data: string; all: string }[] = JSON.parse(
  readFileSync(new URL("./fixtures/coff-empty-selection.json", import.meta.url), "utf8"),
);
for (const fixture of emptySelectionFixtures) {
  test(`${fixture.target} ${fixture.kind} sections match recorded whole-file fallback behavior`, async () => {
    for (const sequential of [false, true]) {
      for (const args of [["-d"], ["-d", "-T", fixture.target], ["-a"], ["-d", "-T", "binary"]]) {
        const { result, releases } = await run(new Uint8Array(Buffer.from(fixture.base64, "base64")), args, {}, sequential);
        const wholeFile = args.includes("-a") || args.includes("binary");
        assert.deepEqual(result, { exitCode: 0, stdout: wholeFile ? fixture.all : fixture.data, stderr: "" });
        assert.equal(releases, 1);
      }
    }
  });
}

for (const [target, expected] of [
  ["pe-i386", "    104 .data payload\n    124 .text payload\n    184 .other payload\n    1a4 .remove payload\n"],
  ["pe-x86-64", "    104 .data payload\n    124 .text payload\n    184 .other payload\n    1a4 .remove payload\n"],
  ["pei-i386", "    268 .data payload\n    288 .text payload\n    2e8 .other payload\n    308 .remove payload\n"],
  ["pei-x86-64", "    278 .data payload\n    298 .text payload\n    2f8 .other payload\n    318 .remove payload\n"],
  ["pe-bigobj-x86-64", "    128 .data payload\n    148 .text payload\n    1a8 .other payload\n    1c8 .remove payload\n"],
]) {
  test(`${target} selects loadable sections automatically and with -T`, async () => {
    for (const selection of [[], ["-T", target!]]) {
      const { result, releases } = await run(coff(target).bytes, ["-d", "-t", "x", ...selection]);
      assert.deepEqual(result, { exitCode: 0, stdout: expected, stderr: "" });
      assert.equal(releases, 1);
    }
  });
}

test("COFF skips a large debug payload with bounded reads, including short metadata reads", async () => {
  const { bytes, data } = coff("pe-x86-64", 1_048_576);
  for (const maxChunkBytes of [7, 65536]) {
    const { result, reads, releases } = await run(bytes, ["-d"], { maxChunkBytes, maxInputBytes: 600 });
    assert.deepEqual(result, { exitCode: 0, stdout: ".data payload\n.text payload\n.other payload\n.remove payload\n", stderr: "" });
    assert.ok(reads.every(read => read.offset + read.length <= data + 64 || read.offset >= data + 64 + 1_048_576));
    assert.ok(reads.every(read => read.length <= maxChunkBytes));
    assert.equal(releases, 1);
  }
});

test("COFF sequential handles retain section selection", async () => {
  const { result } = await run(coff().bytes, ["-d"], {}, true);
  assert.deepEqual(result, { exitCode: 0, stdout: ".data payload\n.text payload\n.other payload\n.remove payload\n", stderr: "" });
});

for (const malformed of ["table", "section", "signature", "target", "binary"] as const) {
  test(`COFF ${malformed} falls back to all bytes before emitting selected sections`, async () => {
    const { bytes, table } = coff("pei-x86-64"), view = new DataView(bytes.buffer);
    if (malformed === "table") view.setUint16(134, 0xffff, true);
    if (malformed === "section") view.setUint32(table + 5 * 40 + 20, bytes.length, true);
    if (malformed === "signature") bytes[128] = 0;
    const target = malformed === "target" ? ["-T", "pe-i386"] : malformed === "binary" ? ["-T", "binary"] : [];
    assert.deepEqual((await run(bytes, ["-d", ...target])).result, (await run(bytes, ["-a"])).result);
  });
}

for (const limit of ["maxInputBytes", "maxOutputBytes", "maxRecordBytes", "maxSteps"] as const) {
  test(`COFF enforces ${limit} and releases the handle`, async () => {
    const { result, releases } = await run(coff().bytes, ["-d"], { [limit]: 5 });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
    assert.equal(releases, 1);
  });
}


test("PE VirtualSize excludes raw alignment padding", async () => {
  const { bytes, table } = coff("pei-x86-64");
  new DataView(bytes.buffer).setUint32(table + 8, 8, true);
  assert.deepEqual((await run(bytes, ["-d", "-t", "x"])).result, {
    exitCode: 0, stdout: "    278 .data pa\n    298 .text payload\n    2f8 .other payload\n    318 .remove payload\n", stderr: "",
  });
});

for (const target of ["pe-x86-64", "pe-bigobj-x86-64"]) {
  test(`${target} resolves long debug section names without reading the symbol table`, async () => {
    const fixture = coff(target), big = target === "pe-bigobj-x86-64";
    const symbols = fixture.bytes.length, strings = symbols + (big ? 20 : 18);
    const name = new TextEncoder().encode(".gnu.linkonce.wi.debug\0");
    const bytes = new Uint8Array(strings + 4 + name.length), view = new DataView(bytes.buffer);
    bytes.set(fixture.bytes); bytes.set(name, strings + 4);
    view.setUint32(big ? 48 : 8, symbols, true); view.setUint32(big ? 52 : 12, 1, true);
    view.setUint32(strings, 4 + name.length, true);
    bytes.fill(0, fixture.table + 80, fixture.table + 88);
    bytes.set(new TextEncoder().encode("/4"), fixture.table + 80);
    const { result, reads } = await run(bytes);
    assert.deepEqual(result, { exitCode: 0, stdout: ".data payload\n.text payload\n.other payload\n.remove payload\n", stderr: "" });
    assert.ok(reads.every(read => read.offset + read.length <= symbols || read.offset >= strings));
    // Invalid string offsets invalidate the selection before any data is emitted.
    bytes[fixture.table + 81] = 57;
    bytes[fixture.table + 82] = 57;
    assert.deepEqual((await run(bytes)).result, (await run(bytes, ["-a"])).result);
  });
}

test("unsupported target names still fail without opening an input", async () => {
  const { result, reads, releases } = await run(coff().bytes, ["-d", "-T", "not-a-target"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("unsupported target 'not-a-target'"), result.stderr);
  assert.equal(reads.length, 0);
  assert.equal(releases, 0);
});
