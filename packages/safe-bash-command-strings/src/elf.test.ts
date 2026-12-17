import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createStringsCommand, type StringsLimits } from "./index.js";

function elf(debug: number, wide = true, little = true, extended = false) {
  const header = wide ? 64 : 52, stride = wide ? 64 : 40;
  const table = header + 32 + debug, bytes = new Uint8Array(table + 4 * stride), view = new DataView(bytes.buffer);
  bytes.set([127, 69, 76, 70, wide ? 2 : 1, little ? 1 : 2, 1]);
  view.setUint16(16, 1, little);
  view.setUint16(18, wide ? 62 : 3, little);
  const word = (at: number, value: number) => wide ? view.setBigUint64(at, BigInt(value), little) : view.setUint32(at, value, little);
  word(wide ? 40 : 32, table);
  view.setUint16(wide ? 52 : 40, header, little);
  view.setUint16(wide ? 58 : 46, stride, little);
  view.setUint16(wide ? 60 : 48, extended ? 0 : 4, little);
  if (extended) word(table + (wide ? 32 : 20), 4);
  // Section order deliberately differs from physical data order.
  for (const [index, offset, length, flags] of [[1, header + 16, 16, 2], [2, header, 16, 2], [3, header + 32, debug, 0]]) {
    const at = table + index! * stride;
    view.setUint32(at + 4, 1, little);
    word(at + 8, flags!); word(at + (wide ? 24 : 16), offset!); word(at + (wide ? 32 : 20), length!);
  }
  bytes.set(new TextEncoder().encode("First allocated\0Second selected\0"), header);
  return bytes;
}

async function measured(bytes: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", bytes);
  const reads: { offset: bigint; requested: number; bytes: number }[] = [];
  const read = fs.read.bind(fs);
  fs.read = async (...args) => {
    const result = await read(...args);
    reads.push({ offset: args[2], requested: args[3], bytes: result.length });
    return result;
  };
  let released = 0, forgotten = 0;
  const release = fs.release.bind(fs), forget = fs.forget.bind(fs);
  fs.release = async (...args) => { released++; await release(...args); };
  fs.forget = async (...args) => { forgotten++; await forget(...args); };
  return { fs, reads, released: () => released, forgotten: () => forgotten };
}

async function run(fs: CommandContext["fs"], args = ["-d", "/input"], limits: Partial<StringsLimits> = {}, context: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createStringsCommand({ limits }).execute({
    command: "strings", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...context,
  });
  return { ...result, stdout, stderr };
}

for (const debug of [0, 1_048_576, 5_242_880]) {
  test(`strings -d skips ${debug} unallocated bytes`, async () => {
    const { fs, reads, released, forgotten } = await measured(elf(debug));
    const result = await run(fs, ["-d", "-t", "x", "/input"]);
    assert.deepEqual(result, { exitCode: 0, stdout: "     50 Second selected\n     40 First allocated\n", stderr: "" });
    assert.ok(reads.reduce((sum, read) => sum + read.bytes, 0) <= 352, String(reads.reduce((sum, read) => sum + read.bytes, 0)));
    assert.ok(reads.length <= 7, String(reads.reduce((sum, read) => sum + read.bytes, 0)));
    assert.equal(released(), 1);
    assert.ok(forgotten() > 0);
  });
}

for (const wide of [false, true]) for (const little of [false, true]) for (const extended of [false, true]) {
  test(`ELF${wide ? 64 : 32} ${little ? "little" : "big"} endian, extended count ${extended}`, async () => {
    const { fs, reads } = await measured(elf(1024, wide, little, extended));
    const start = wide ? 64 : 52;
    assert.deepEqual(await run(fs, ["-d", "-t", "d", "/input"], { maxChunkBytes: 7 }), {
      exitCode: 0, stdout: `${String(start + 16).padStart(7)} Second selected\n${String(start).padStart(7)} First allocated\n`, stderr: "",
    });
    assert.ok(reads.every(read => read.requested <= 7));
  });
}

// GNU binutils 2.44 falls back to all bytes when no nonempty data section was scanned.
for (const selection of ["unallocated", "nobits", "empty", "nonprintable"] as const) {
  test(`ELF data scan with ${selection} sections`, async () => {
    const bytes = elf(16), view = new DataView(bytes.buffer), table = 112;
    bytes.set(new TextEncoder().encode("Debug text\0"), 96);
    for (const index of [1, 2]) {
      const at = table + index * 64;
      if (selection === "unallocated") view.setBigUint64(at + 8, 0n, true);
      if (selection === "nobits") view.setUint32(at + 4, 8, true);
      if (selection === "empty") view.setBigUint64(at + 32, 0n, true);
    }
    if (selection === "nonprintable") bytes.fill(0, 64, 96);
    const { fs, released, forgotten } = await measured(bytes);
    assert.deepEqual(await run(fs), {
      exitCode: 0, stderr: "",
      stdout: selection === "nonprintable" ? "" : "First allocated\nSecond selected\nDebug text\n",
    });
    assert.equal(released(), 1);
    assert.ok(forgotten() > 0);
  });
}

for (const capability of ["absent", "false", "unsupported", "no-revision"] as const) {
  test(`sequential fallback when random access is ${capability}`, async () => {
    const bytes = elf(1024), { fs, reads, released } = await measured(bytes);
    if (capability === "absent") delete fs.fileInfo;
    else if (capability === "no-revision") {
      const getattr = fs.getattr.bind(fs);
      fs.getattr = async (...args) => { const stat = { ...await getattr(...args) }; delete stat.revision; return stat; };
    } else fs.fileInfo = async () => {
      if (capability === "unsupported") throw new FsError("ENOTSUP");
      return { seekable: false };
    };
    let position = 0n;
    const read = fs.read.bind(fs);
    fs.read = async (ino, fh, offset, size, controls) => {
      assert.equal(offset, position);
      const bytes = await read(ino, fh, offset, size, controls); position += BigInt(bytes.length); return bytes;
    };
    assert.deepEqual(await run(fs), { exitCode: 0, stdout: "Second selected\nFirst allocated\n", stderr: "" });
    assert.equal(reads.reduce((sum, read) => sum + read.bytes, 0), bytes.length);
    assert.equal(released(), 1);
  });
}

for (const failure of ["text", "target", "table", "section", "extended", "unsafe", "nobits"] as const) {
  test(`ELF fallback and selection: ${failure}`, async () => {
    const bytes = failure === "text" ? new TextEncoder().encode("ordinary text\n") : elf(16);
    const view = new DataView(bytes.buffer), table = 112;
    if (failure === "table") view.setBigUint64(40, BigInt(bytes.length - 1), true);
    if (failure === "section") view.setBigUint64(table + 2 * 64 + 24, BigInt(bytes.length), true);
    if (failure === "extended") { view.setUint16(60, 0, true); view.setBigUint64(table + 32, 1n << 60n, true); }
    if (failure === "unsafe") view.setBigUint64(40, 1n << 60n, true);
    if (failure === "nobits") view.setUint32(table + 64 + 4, 8, true);
    const { fs, released } = await measured(bytes);
    const all = await run(fs, ["-a", "/input"]);
    const args = failure === "target" ? ["-d", "-T", "elf32-i386", "/input"] : ["-d", "/input"];
    assert.deepEqual(await run(fs, args), failure === "nobits" ? { exitCode: 0, stdout: "First allocated\n", stderr: "" } : all);
    assert.equal(released(), 2);
  });
}

test("matching explicit targets retain section selection", async () => {
  for (const wide of [false, true]) {
    const { fs } = await measured(elf(16, wide));
    assert.equal((await run(fs, ["-d", "-T", wide ? "elf64-x86-64" : "elf32-i386", "/input"])).stdout, "Second selected\nFirst allocated\n");
  }
});

test("short reads fill metadata and selected regions", async () => {
  const { fs, released } = await measured(elf(1_048_576));
  const read = fs.read.bind(fs);
  fs.read = (ino, fh, offset, size, controls) => read(ino, fh, offset, Math.min(3, size), controls);
  assert.deepEqual(await run(fs), { exitCode: 0, stdout: "Second selected\nFirst allocated\n", stderr: "" });
  assert.equal(released(), 1);
});

for (const operation of ["open", "getattr", "fileInfo", "read", "release"] as const) {
  test(`input ${operation} failure cleans up and continues to the next file`, async () => {
    const { fs, released, forgotten } = await measured(elf(16));
    const original = fs[operation]!.bind(fs);
    let failed = false;
    Object.assign(fs, { [operation]: async (...args: unknown[]) => {
      if (!failed) {
        failed = true;
        if (operation === "release") await Reflect.apply(original, fs, args);
        throw new FsError("EACCES");
      }
      return Reflect.apply(original, fs, args);
    } });
    const result = await run(fs, ["-d", "/input", "/input"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, operation === "release" ? "Second selected\nFirst allocated\n".repeat(2) : "Second selected\nFirst allocated\n");
    assert.ok(result.stderr.includes("EACCES"), result.stderr);
    assert.equal(released(), operation === "open" ? 1 : 2);
    assert.ok(forgotten() >= 2);
  });
}

for (const badRead of ["empty", "oversized", "changed"] as const) {
  test(`rejects ${badRead} reads and releases the input`, async () => {
    const { fs, released } = await measured(elf(16));
    const read = fs.read.bind(fs);
    fs.read = async (...args) => {
      if (badRead === "empty") return new Uint8Array();
      if (badRead === "oversized") return new Uint8Array(args[3] + 1);
      const bytes = await read(...args);
      await writeFuseFile(fs, "/input", elf(32));
      return bytes;
    };
    const result = await run(fs);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(badRead === "changed" ? "EAGAIN" : "EIO"), result.stderr);
    assert.equal(released(), badRead === "changed" ? 2 : 1);
  });
}

for (const limit of ["maxInputBytes", "maxOutputBytes", "maxRecordBytes", "maxSteps"] as const) {
  test(`${limit} remains enforced and releases the input`, async () => {
    const { fs, released } = await measured(elf(1_048_576));
    const result = await run(fs, ["-d", "/input"], { [limit]: limit === "maxInputBytes" ? 351 : 5 });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
    assert.equal(released(), 1);
  });
}

test("input budget accumulates across seekable and sequential operands", async () => {
  const { fs, released } = await measured(elf(0));
  let count = 0;
  const info = fs.fileInfo!.bind(fs);
  fs.fileInfo = async (...args) => ++count === 2 ? { seekable: false } : info(...args);
  const result = await run(fs, ["-d", "/input", "/input"], { maxInputBytes: 500 });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "Second selected\nFirst allocated\n");
  assert.ok(result.stderr.includes("input limit exceeded"), result.stderr);
  assert.equal(released(), 2);
});

test("cancellation during a read releases and forgets the file", async () => {
  const { fs, released, forgotten } = await measured(elf(16));
  const controller = new AbortController(), read = fs.read.bind(fs);
  fs.read = async (...args) => { const bytes = await read(...args); controller.abort(); return bytes; };
  await assert.rejects(run(fs, undefined, {}, { signal: controller.signal }), { name: "AbortError" });
  assert.equal(released(), 1);
  assert.ok(forgotten() > 0);
});

test("stdout failure releases the file and does not open another operand", async () => {
  const { fs, released } = await measured(elf(16));
  const result = await run(fs, ["-d", "/input", "/input"], { maxChunkBytes: 1 }, {
    stdout: { async write() { throw new FsError("EIO"); } },
  });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("EIO"), result.stderr);
  assert.equal(released(), 1);
});

test("read failures take precedence over release failures", async () => {
  const { fs, released, forgotten } = await measured(elf(16));
  const release = fs.release.bind(fs);
  fs.read = async () => { throw new FsError("EACCES"); };
  fs.release = async (...args) => { await release(...args); throw new FsError("EIO"); };
  const result = await run(fs);
  assert.ok(result.stderr.includes("EACCES"), result.stderr);
  assert.equal(released(), 1);
  assert.ok(forgotten() > 0);
});

test("-d still scans stdin sequentially and -a scans all named bytes", async () => {
  const { fs, reads } = await measured(elf(16));
  assert.equal((await run(fs, ["-d"], {}, { stdin: toByteSource("stdin text\0") })).stdout, "stdin text\n");
  assert.equal(reads.length, 0);
  assert.equal((await run(fs, ["-da", "/input"])).stdout, "First allocated\nSecond selected\n");
});

test("missing and empty operands report errors and continue", async () => {
  const { fs, released } = await measured(elf(16));
  const result = await run(fs, ["-d", "/missing", "", "/input"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "Second selected\nFirst allocated\n");
  assert.equal(result.stderr.split("ENOENT").length - 1, 2);
  assert.equal(released(), 1);
});

// GNU binutils 2.44: options select the initial mode; a positional dash
// permanently selects full scans for the remaining file operands.
for (const [args, modes] of [
  [["-d", "/input", "-", "/input"], [true, false]],
  [["-", "-d", "/input"], [false]],
  [["/input", "-", "-d", "/input"], [true, false]],
  [["-d", "/input", "--", "-", "/input"], [true, false]],
  [["-ad", "/input", "/input"], [true, true]],
  [["-da", "/input", "-", "/input"], [false, false]],
] as const) {
  test(`positional scan mode: ${args.join(" ")}`, async () => {
    const { fs, released } = await measured(elf(16));
    assert.deepEqual(await run(fs, [...args]), {
      exitCode: 0, stderr: "",
      stdout: modes.map(data => data ? "Second selected\nFirst allocated\n" : "First allocated\nSecond selected\n").join(""),
    });
    assert.equal(released(), modes.length);
  });
}

test("input budget spans data and dash-selected full scans", async () => {
  const { fs, released } = await measured(elf(16));
  const result = await run(fs, ["-d", "/input", "-", "/input"], { maxInputBytes: 500 });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "Second selected\nFirst allocated\n");
  assert.ok(result.stderr.includes("input limit exceeded"), result.stderr);
  assert.equal(released(), 2);
});

for (const wide of [false, true]) for (const little of [false, true]) {
  test(`generic ELF${wide ? 64 : 32} ${little ? "little" : "big"} target selects sections`, async () => {
    const { fs } = await measured(elf(16, wide, little));
    const target = `elf${wide ? 64 : 32}-${little ? "little" : "big"}`;
    assert.deepEqual(await run(fs, ["-d", "-T", target, "/input"]), {
      exitCode: 0, stdout: "Second selected\nFirst allocated\n", stderr: "",
    });
  });
}


for (const [target, machine] of [["elf32-x86-64", 62], ["elf32-iamcu", 6]] as const) {
  test(`${target} checks the ELF machine as well as its class`, async () => {
    const bytes = elf(16, false);
    new DataView(bytes.buffer).setUint16(18, machine, true);
    const { fs } = await measured(bytes);
    assert.deepEqual(await run(fs, ["-d", "-T", target, "/input"]), {
      exitCode: 0, stdout: "Second selected\nFirst allocated\n", stderr: "",
    });
    assert.deepEqual(await run(fs, ["-d", "-T", "elf32-i386", "/input"]), await run(fs, ["-a", "/input"]));
  });
}

// GNU binutils 2.44: unique long-option prefixes select the same scan mode,
// and the last -a/--all or -d/--data option wins.
for (const [args, data] of [
  [["--data"], true],
  [["--da"], true],
  [["-d", "--all"], false],
  [["-d", "--al"], false],
  [["--al", "--da"], true],
  [["--da", "-a"], false],
] as const) {
  test(`abbreviated scan mode: ${args.join(" ")}`, async () => {
    const { fs, released } = await measured(elf(16));
    assert.deepEqual(await run(fs, [...args, "/input"]), {
      exitCode: 0, stderr: "",
      stdout: data ? "Second selected\nFirst allocated\n" : "First allocated\nSecond selected\n",
    });
    assert.equal(released(), 1);
  });
}
