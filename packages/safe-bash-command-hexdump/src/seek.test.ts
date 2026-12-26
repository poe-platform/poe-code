import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "safe-bash-contracts";
import { run } from "./test-helpers.js";

async function measuredFile(size: number) {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(size).fill(65);
  await writeFuseFile(fs, "/input", input);
  const reads: { offset: bigint; requested: number; bytes: number }[] = [];
  const read = fs.read.bind(fs);
  fs.read = async (ino, fh, offset, requested, controls) => {
    const bytes = await read(ino, fh, offset, requested, controls);
    reads.push({ offset, requested, bytes: bytes.length });
    return bytes;
  };
  let releases = 0;
  const release = fs.release.bind(fs);
  fs.release = async (...args) => { releases++; await release(...args); };
  return { fs, input, reads, releases: () => releases };
}

// Recorded BSD hexdump canonical output for ASCII A bytes.
const row = "  41 41 41 41 41 41 41 41  41 41 41 41 41 41 41 41  |AAAAAAAAAAAAAAAA|\n";
for (const size of [32, 52_000, 5_200_000]) {
  test(`fixed suffix reads only 16 bytes from a ${size}-byte file`, async () => {
    const { fs, input, reads, releases } = await measuredFile(size);
    const start = size - 16;
    assert.deepEqual(await run(["-C", "-s", String(start), "-n16", "/input"], undefined, {}, { fs }), {
      exitCode: 0, stderr: "",
      stdout: Buffer.from(start.toString(16).padStart(8, "0") + row + size.toString(16).padStart(8, "0") + "\n").toString("hex"),
    });
    assert.equal(reads.length, 1);
    assert.deepEqual(reads, [{ offset: BigInt(start), requested: 16, bytes: 16 }]);
    assert.equal(releases(), 1);
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  });
}

for (const capability of ["absent", "false", "unsupported"] as const) {
  test(`skipping an unknown or unseekable regular file fails: ${capability}`, async () => {
    const { fs, reads, releases } = await measuredFile(20_000);
    if (capability === "absent") delete fs.fileInfo;
    else fs.fileInfo = async () => {
      if (capability === "unsupported") throw new FsError("ENOTSUP");
      return { seekable: false, wholeFile: true };
    };
    const result = await run(["-C", "-s19984", "-n16", "/input"], undefined, {}, { fs });
    assert.deepEqual(result, {
      exitCode: 1, stdout: "", stderr: Buffer.from("hexdump: /input: Illegal seek\n").toString("hex"),
    });
    assert.deepEqual(reads, []);
    assert.equal(releases(), 1);
  });
}

test("range capability suffices without arbitrary seek support", async () => {
  const { fs, reads, releases } = await measuredFile(20_000);
  const open = fs.open.bind(fs);
  const ranges: [bigint, bigint | undefined][] = [];
  fs.openReadRange = async (ino, start, end, controls) => {
    ranges.push([start, end]);
    return open(ino, { access: "read", ...controls });
  };
  fs.fileInfo = async () => ({ seekable: false });
  fs.openSnapshot = async () => { assert.fail("range must precede snapshot"); };
  assert.equal((await run(["-C", "-s10000", "-n16", "/input"], undefined, {}, { fs })).exitCode, 0);
  assert.deepEqual(ranges, [[10000n, 10016n]]);
  assert.deepEqual(reads, [{ offset: 10000n, requested: 16, bytes: 16 }]);
  assert.equal(releases(), 1);
});

test("skip crosses files and keeps partially filled output rows", async () => {
  const { fs, reads } = await measuredFile(20_000);
  await writeFuseFile(fs, "/first", new Uint8Array(10));
  await writeFuseFile(fs, "/last", new Uint8Array(12).fill(65));
  const result = await run(["-C", "-s20006", "-n16", "/first", "/input", "/last"], undefined, {}, { fs });
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: Buffer.from("00004e26" + row + "00004e36\n").toString("hex") });
  assert.equal(reads.reduce((sum, read) => sum + read.bytes, 0), 16);
  assert.equal(reads[0]?.offset, 19996n);
});

test("hd preserves squeezed rows and final addresses after skipping", async () => {
  const { fs, reads } = await measuredFile(20_000);
  const result = await run(["-s19952", "-n48", "/input"], undefined, {}, { fs }, "hd");
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: Buffer.from("00004df0" + row + "*\n00004e20\n").toString("hex") });
  assert.deepEqual(reads, [{ offset: 19952n, requested: 48, bytes: 48 }]);
});

test("custom widths and partial rows preserve native addresses", async () => {
  const { fs, reads } = await measuredFile(20_000);
  const result = await run(["-v", "-s19993", "-n7", "-e", '"%07.7_ax " 4/1 "%02x " "\\n"', "-e", '"%07.7_Ax\\n"', "/input"], undefined, {}, { fs });
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: Buffer.from("0004e19 41 41 41 41\n0004e1d 41 41 41   \n0004e20\n").toString("hex") });
  assert.deepEqual(reads, [{ offset: 19993n, requested: 7, bytes: 7 }]);
});

test("stdin without skipping remains sequential and closes after the selected count", async () => {
  let pulls = 0, closed = 0;
  const stdin = { async *[Symbol.asyncIterator]() {
    try {
      pulls++; yield new Uint8Array(16).fill(65);
      assert.fail("must not read beyond requested count");
    } finally { closed++; }
  } };
  const result = await run(["-C", "-n16"], undefined, {}, { stdin });
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: Buffer.from("00000000" + row + "00000010\n").toString("hex") });
  assert.equal(pulls, 1);
  assert.equal(closed, 1);
});

test("short positioned reads advance by their actual extent", async () => {
  const { fs, reads, releases } = await measuredFile(20_000);
  const read = fs.read.bind(fs);
  fs.read = (ino, fh, offset, requested, controls) => read(ino, fh, offset, Math.min(3, requested), controls);
  const result = await run(["-C", "-s19984", "-n16", "/input"], undefined, {}, { fs });
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: Buffer.from("00004e10" + row + "00004e20\n").toString("hex") });
  assert.deepEqual(reads.map(read => read.offset), [19984n, 19987n, 19990n, 19993n, 19996n, 19999n]);
  assert.equal(reads.reduce((sum, read) => sum + read.bytes, 0), 16);
  assert.equal(releases(), 1);
});

for (const maximum of [15, 16]) test(`positioned input still obeys its ${maximum}-byte budget`, async () => {
  const { fs, reads, releases } = await measuredFile(20_000);
  const result = await run(["-C", "-s19984", "-n16", "/input"], undefined, { limits: { maxInputBytes: maximum } }, { fs });
  assert.equal(result.exitCode, maximum === 16 ? 0 : 1);
  if (maximum === 15) {
    assert.equal(result.stdout, "");
    assert.equal(Buffer.from(result.stderr, "hex").toString(), "hexdump: input bytes limit exceeded\n");
  }
  assert.deepEqual(reads, [{ offset: 19984n, requested: 16, bytes: 16 }]);
  assert.equal(releases(), 1);
});

test("skipping beyond EOF counts only actual bytes and performs no payload read", async () => {
  const { fs, reads, releases } = await measuredFile(10);
  await writeFuseFile(fs, "/empty", new Uint8Array());
  const before = releases();
  const result = await run(["-C", "-s100", "/empty", "/input"], undefined, {}, { fs });
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: Buffer.from("0000000a\n").toString("hex") });
  assert.deepEqual(reads, []);
  assert.equal(releases() - before, 2);
});

test("unsupported range opening falls back to a pinned snapshot and its size", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new Uint8Array(32).fill(65));
  const openSnapshot = fs.openSnapshot!.bind(fs);
  let snapshots = 0;
  const wrapped = { ...fs,
    async openReadRange() { throw new FsError("ENOTSUP"); },
    async openSnapshot(...args: Parameters<NonNullable<typeof fs.openSnapshot>>) {
      const fh = await openSnapshot(...args);
      snapshots++;
      await writeFuseFile(fs, "/input", new Uint8Array(1).fill(66));
      return fh;
    },
    async open() { assert.fail("snapshot must not fall back to live open"); },
  };
  const result = await run(["-C", "-s16", "-n16", "/input"], undefined, {}, { fs: wrapped });
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: Buffer.from("00000010" + row + "00000020\n").toString("hex") });
  assert.equal(snapshots, 1);
});

test("unsupported snapshots fall back to a capable ordinary handle", async () => {
  const { fs, reads } = await measuredFile(32);
  fs.openSnapshot = async () => { throw new FsError("ENOTSUP"); };
  assert.equal((await run(["-C", "-s16", "-n16", "/input"], undefined, {}, { fs })).exitCode, 0);
  assert.deepEqual(reads, [{ offset: 16n, requested: 16, bytes: 16 }]);
});

test("permission failure does not fall back or consume skipped bytes", async () => {
  const { fs, reads, releases } = await measuredFile(32);
  fs.openReadRange = async () => { throw new FsError("EACCES"); };
  fs.openSnapshot = async () => { assert.fail("permission errors must not fall back"); };
  const result = await run(["-C", "-s16", "-n16", "/input"], undefined, {}, { fs });
  assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: Buffer.from("hexdump: /input: Permission denied\n").toString("hex") });
  assert.deepEqual(reads, []);
  assert.equal(releases(), 0);
});

for (const failure of ["fileInfo", "read"] as const) test(`${failure} error releases the acquired snapshot`, async () => {
  const { fs, releases } = await measuredFile(32);
  fs[failure] = async () => { throw new FsError("EIO"); };
  const result = await run(["-C", "-s16", "-n16", "/input"], undefined, {}, { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.from(result.stderr, "hex").toString(), "hexdump: /input: Input/output error\n");
  assert.equal(releases(), 1);
});

test("cancellation during positioned read releases without emitting bytes", async () => {
  const { fs, reads, releases } = await measuredFile(32);
  const caller = new AbortController();
  const read = fs.read.bind(fs);
  fs.read = async (...args) => {
    const bytes = await read(...args);
    caller.abort(false);
    return bytes;
  };
  await assert.rejects(run(["-C", "-s16", "-n16", "/input"], undefined, {}, {
    fs, signal: caller.signal,
    stdout: { async write() { assert.fail("no output after cancellation"); } },
  }), error => error === false);
  assert.deepEqual(reads, [{ offset: 16n, requested: 16, bytes: 16 }]);
  assert.equal(releases(), 1);
});

for (const dialect of [undefined, "bsd", "util-linux"] as const) {
  for (const name of ["hexdump", "hd"]) {
    for (const skip of ["-s1", "-s99", "--skip=1"]) {
      test(`${dialect ?? "default"} ${name} rejects ${skip} on stdin without consuming it`, async () => {
        let opened = 0;
        const stdin = { async *[Symbol.asyncIterator]() { opened++; yield Buffer.from("abc"); } };
        assert.deepEqual(await run([skip], undefined, dialect ? { dialect } : {}, { stdin }, name), {
          exitCode: 1, stdout: "", stderr: Buffer.from(`${name}: stdin: Illegal seek\n`).toString("hex"),
        });
        assert.equal(opened, 0);
      });
    }
    test(`${dialect ?? "default"} ${name} accepts a zero skip on stdin`, async () => {
      assert.deepEqual(await run(["-s0"], Buffer.from("abc"), dialect ? { dialect } : {}, {}, name),
        await run([], Buffer.from("abc"), dialect ? { dialect } : {}, {}, name));
    });
    test(`${dialect ?? "default"} ${name} with zero count never opens stdin`, async () => {
      const stdin = { async *[Symbol.asyncIterator]() { assert.fail("must not open stdin"); yield Buffer.from("abc"); } };
      assert.deepEqual(await run(["-s1", "-n0"], undefined, dialect ? { dialect } : {}, { stdin }, name), {
        exitCode: 0, stdout: "", stderr: "",
      });
    });
  }
}
