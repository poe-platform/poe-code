import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {crc32, deflateSync} from "node:zlib";
import {createMemoryFuseFileSystem, readFuseFile, renameFusePath, writeFuseFile} from "@poe-code/safe-fs";
import {FsError} from "@poe-code/safe-fs/contracts";
import {RustWasmBash} from "./index.js";

function chunk(kind, data = Buffer.alloc(0)) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(kind, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

function png(side) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side);
  header.writeUInt32BE(side, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc((side * 4 + 1) * side), {level: 0})), chunk("IEND"),
  ]);
}

async function fixture(bytes, onRead) {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/input.png", bytes);
  const reads = [], handles = new Set();
  const fs = new Proxy(backing, {get(target, key) {
    if (key === "read") return async (ino, fh, offset, size, options) => {
      const data = await target.read(ino, fh, offset, size, options);
      reads.push([offset, data.length, size]);
      await onRead?.(target, reads.length, data);
      return data;
    };
    if (["open", "openSnapshot", "openReadRange"].includes(key) && target[key]) return async (...args) => {
      const fh = await target[key](...args);
      handles.add(fh);
      return fh;
    };
    if (key === "release") return async (ino, fh, options) => {
      handles.delete(fh);
      return target.release(ino, fh, options);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  return {backing, fs, reads, handles, bash: new RustWasmBash({cwd: "/", forceNative: true})};
}

test("native PNG ping reads metadata independently of compressed payload size", async () => {
  const totals = [];
  for (const side of [32, 512, 1024]) {
    const bytes = png(side);
    const {backing, fs, reads, handles, bash} = await fixture(bytes);
    try {
      const result = await bash.exec("identify -ping -format '%m %w %h %z %n\\n' /input.png", {fs});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `PNG ${side} ${side} 8 1\n`, ""]);
      assert.equal(bash._companion, null);
      assert.equal(handles.size, 0);
      assert.deepEqual(Buffer.from(await readFuseFile(backing, "/input.png")), bytes);
      totals.push(reads.reduce((n, [, length]) => n + length, 0));
      assert.ok(totals.at(-1) <= 4096, `read ${totals.at(-1)} of ${bytes.length} bytes`);
    } finally {await bash.dispose();}
  }
  assert.equal(new Set(totals).size, 1, `payload-dependent reads: ${totals}`);
});

test("PNG ping retains metadata after IDAT and reports the original operand size", async () => {
  const original = png(32);
  const density = Buffer.alloc(9);
  density.writeUInt32BE(10000);
  density.writeUInt32BE(20000, 4);
  density[8] = 1;
  const bytes = Buffer.concat([
    original.subarray(0, -12), chunk("pHYs", density), chunk("IEND"),
    Buffer.from("\n__EXIF__:Artist=retained\n"),
  ]);
  const {fs, handles, bash} = await fixture(bytes);
  try {
    const result = await bash.exec("identify -ping -format '%m %w %h %z %[channels] %x %y %U %B' png:/input.png[0]", {fs});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `PNG 32 32 8 srgba 100 200 PixelsPerCentimeter ${bytes.length}`, ""]);
    const verbose = await bash.exec("identify -ping -verbose /input.png", {fs});
    assert.equal(verbose.exitCode, 0, verbose.stderr);
    assert.ok(verbose.stdout.includes(`Filesize: ${bytes.length}B`));
    assert.ok(!verbose.stdout.includes("Entropy:"));
    assert.ok(verbose.stdout.includes("  Channels: 4\n  Alpha: True\n"));
    assert.equal(handles.size, 0);
  } finally {await bash.dispose();}
});

test("PNG ping skips damaged pixel data while full decoding still rejects it", async () => {
  const bytes = png(32);
  bytes[bytes.length >> 1] ^= 1;
  const {fs, handles, bash} = await fixture(bytes);
  try {
    const ping = await bash.exec("identify -ping -format '%w %h' /input.png", {fs});
    assert.deepEqual([ping.exitCode, ping.stdout, ping.stderr], [0, "32 32", ""]);
    const decode = await bash.exec("convert /input.png /output.ppm", {fs});
    assert.notEqual(decode.exitCode, 0);
    assert.ok(decode.stderr.includes("CRC"), decode.stderr);
    assert.equal(handles.size, 0);
  } finally {await bash.dispose();}
});

test("PNG ping rejects invalid headers and truncated chunk bounds", async () => {
  const original = png(32);
  const invalid = [];
  for (const [offset, value] of [[0, 0], [8, 3], [9, 1], [10, 1], [11, 1], [12, 2]]) {
    const header = Buffer.from(original.subarray(16, 29));
    if (offset === 0) header.writeUInt32BE(0);
    else header[offset] = value;
    invalid.push(Buffer.concat([original.subarray(0, 8), chunk("IHDR", header), original.subarray(33)]));
  }
  const badCrc = Buffer.from(original);
  badCrc[29] ^= 1;
  const badLength = Buffer.from(original);
  badLength.writeUInt32BE(0xffffffff, 33);
  invalid.push(badCrc, badLength, original.subarray(0, 24), original.subarray(0, -1), original.subarray(0, -12));
  for (const bytes of invalid) {
    const {fs, handles, bash} = await fixture(bytes);
    try {
      const result = await bash.exec("identify -ping -format '%w %h' /input.png", {fs});
      assert.notEqual(result.exitCode, 0);
      assert.equal(result.stdout, "");
      assert.equal(handles.size, 0);
    } finally {await bash.dispose();}
  }
});

test("PNG ping retains the opened file when its pathname is replaced", async () => {
  const {fs, handles, bash} = await fixture(png(32), async (backing, count) => {
    if (count === 1) {
      await renameFusePath(backing, "/input.png", "/old.png");
      await writeFuseFile(backing, "/input.png", png(64));
    }
  });
  try {
    const result = await bash.exec("identify -ping -format '%w %h' /input.png", {fs});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "32 32", ""]);
    assert.equal(handles.size, 0);
  } finally {await bash.dispose();}
});

test("PNG ping releases the input when cancelled during metadata reads", async () => {
  const controller = new AbortController();
  const reason = new Error("stop PNG metadata read");
  const {fs, handles, bash} = await fixture(png(32), (_backing, count) => {
    if (count === 2) controller.abort(reason);
  });
  try {
    await assert.rejects(bash.exec("identify -ping /input.png", {fs, signal: controller.signal}), error => error === reason);
    assert.equal(handles.size, 0);
  } finally {await bash.dispose();}
});

test("PNG ping charges metadata reads to the input budget and closes on exhaustion", async () => {
  const {fs, reads, handles, bash} = await fixture(png(1024));
  try {
    const result = await bash.exec("identify -ping -format '%w %h' /input.png", {fs, limits: {maxInputBytes: 64}});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "1024 1024", ""]);
    assert.ok(reads.reduce((n, [, length]) => n + length, 0) <= 64);
    assert.equal(handles.size, 0);
    await assert.rejects(bash.exec("identify -ping /input.png", {fs, limits: {maxInputBytes: 32}}), /maxInputBytes/);
    assert.equal(handles.size, 0);
  } finally {await bash.dispose();}
});

test("PNG ping keeps transparency and ancillary CRC handling", async () => {
  const header = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 4, 3, 0, 0, 0]);
  const density = chunk("pHYs", Buffer.from([0, 0, 39, 16, 0, 0, 39, 16, 1]));
  for (const corrupt of [false, true]) {
    const physical = Buffer.from(density);
    if (corrupt) physical[physical.length - 1] ^= 1;
    const bytes = Buffer.concat([
      Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
      chunk("PLTE", Buffer.from([255, 0, 0])), chunk("tRNS", Buffer.from([0])),
      chunk("IDAT", deflateSync(Buffer.from([0, 0]))), physical, chunk("IEND"),
    ]);
    const {fs, handles, bash} = await fixture(bytes);
    try {
      const result = await bash.exec("identify -ping -format '%w %h %z %[channels] %x' /input.png", {fs});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `1 1 4 srgba ${corrupt ? 72 : 100}`, ""]);
      assert.equal(handles.size, 0);
    } finally {await bash.dispose();}
  }
});

test("PNG ping reads EXIF resolution after image data", async () => {
  const original = png(32);
  // Little-endian TIFF: XResolution=150/1, YResolution=300/1, inches.
  const exif = Buffer.from("49492a000800000003001a01050001000000320000001b010500010000003a0000002801030001000000020000000000000096000000010000002c01000001000000", "hex");
  const bytes = Buffer.concat([original.subarray(0, -12), chunk("eXIf", exif), chunk("IEND")]);
  const {fs, handles, bash} = await fixture(bytes);
  try {
    const result = await bash.exec("identify -ping -format '%x %y %U' /input.png", {fs});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "150 300 PixelsPerInch", ""]);
    assert.equal(handles.size, 0);
  } finally {await bash.dispose();}
});

test("PNG ping default output uses file size and other formats keep working", async () => {
  const bytes = png(32);
  const {backing, fs, handles, bash} = await fixture(bytes);
  try {
    const result = await bash.exec("identify -ping /input.png", {fs});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0,
      `/input.png PNG 32x32 32x32+0+0 8-bit sRGB ${bytes.length}B 0.000u 0:00.000\n`, ""]);
    await writeFuseFile(backing, "/other.ppm", Buffer.from("P6\n1 1\n255\nabc"));
    const other = await bash.exec("identify -ping -format '%m %w %h' /other.ppm", {fs});
    assert.deepEqual([other.exitCode, other.stdout, other.stderr], [0, "PPM 1 1", ""]);
    assert.equal(handles.size, 0);
  } finally {await bash.dispose();}
});

test("PNG ping supports short reads and rejects provider overreads with cleanup", async () => {
  for (const oversized of [false, true]) {
    const {fs, handles, bash} = await fixture(png(32));
    const provider = new Proxy(fs, {get(target, key) {
      if (key === "read") return async (ino, fh, offset, size, options) => {
        const data = await target.read(ino, fh, offset, oversized ? size : Math.min(size, 3), options);
        return oversized ? Buffer.concat([data, Buffer.alloc(1)]) : data;
      };
      return Reflect.get(target, key);
    }});
    try {
      const result = await bash.exec("identify -ping -format '%w %h' /input.png", {fs: provider});
      if (oversized) {
        assert.notEqual(result.exitCode, 0);
        assert.equal(result.stdout, "");
        assert.ok(result.stderr.includes("EIO"), result.stderr);
      } else {
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "32 32", ""]);
      }
      assert.equal(handles.size, 0);
    } finally {await bash.dispose();}
  }
});

test("non-PNG ping collects JPEG bytes with bounded larger reads on one handle", async (t) => {
  const jpeg = readFileSync(new URL("../tests/fixtures/subsampled-progressive.jpg", import.meta.url));
  const comment = Buffer.alloc(60004, 65);
  comment.set([0xff, 0xfe, 0xea, 0x62]);
  const bytes = Buffer.concat([jpeg.subarray(0, 2), ...Array(8).fill(comment), jpeg.subarray(2)]);
  const collected = [];
  const {backing, fs, reads, handles, bash} = await fixture(bytes, async (target, count, data) => {
    collected.push(Buffer.from(data));
    if (count === 1) {
      await renameFusePath(target, "/input.png", "/old.jpg");
      await writeFuseFile(target, "/input.png", png(64));
    }
  });
  try {
    const result = await bash.exec("identify -ping -format '%m %w %h %z %n %B' /input.png", {fs});
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.concat(collected), bytes);
    t.diagnostic(`${reads.length} reads for ${bytes.length} JPEG bytes`);
    assert.ok(reads.length <= Math.ceil(bytes.length / 65536) + 2, `used ${reads.length} reads for ${bytes.length} bytes`);
    assert.ok(reads.some(([, , size]) => size > 4096));
    assert.ok(reads.every(([, , size]) => size <= 65536));
    const ordinary = await bash.exec("identify -format '%m %w %h %z %n %B' /old.jpg", {fs: backing});
    assert.equal(result.stdout, ordinary.stdout);
    assert.equal(ordinary.exitCode, 0, ordinary.stderr);
    assert.equal(bash._companion, null);
    assert.equal(handles.size, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(backing, "/old.jpg")), bytes);
  } finally {await bash.dispose();}
});


for (const mode of ["short", "sequential", "no-info", "early-eof", "overread", "read-error", "cancel", "cleanup-error"]) {
  test(`non-PNG ping preserves ${mode} and closes the retained handle`, async () => {
    const bytes = Buffer.concat([Buffer.from("P6\n1 1\n255\nabc"), Buffer.alloc(131072, 65)]);
    const collected = [];
    const {fs, reads, handles, bash} = await fixture(bytes, (_target, _count, data) => collected.push(Buffer.from(data)));
    const controller = new AbortController();
    const reason = new Error("stop fallback read");
    let acquired = 0, forgotten = 0, opened = 0;
    const provider = new Proxy(fs, {get(target, key) {
      if (key === "lookup") return async (...args) => {const entry = await target.lookup(...args); acquired++; return entry;};
      if (key === "forget") return async (ino, count) => {await target.forget(ino, count); forgotten += Number(count);};
      if (key === "open") return async (...args) => {opened++; return target.open(...args);};
      if (key === "fileInfo") return async (...args) => {
        if (mode === "no-info") throw new FsError("ENOTSUP", {syscall: "fileInfo"});
        const info = await target.fileInfo(...args);
        return mode === "sequential" ? {...info, seekable: false, wholeFile: false} : info;
      };
      if (key === "getattr") return async (...args) => {
        const stat = await target.getattr(...args);
        return mode === "sequential" ? {...stat, size: 0n} : mode === "early-eof" ? {...stat, size: BigInt(bytes.length + 999)} : stat;
      };
      if (key === "read") return async (ino, fh, offset, size, options) => {
        if (reads.length > 0 && mode === "read-error") throw new Error("EIO: injected fallback read failure");
        if (reads.length === 1 && mode === "cancel") controller.abort(reason);
        const data = await target.read(ino, fh, offset, mode === "short" ? Math.min(size, 997) : size, options);
        return mode === "overread" && reads.length > 1 ? Buffer.concat([data, Buffer.alloc(size + 1 - data.length)]) : data;
      };
      if (key === "release" && mode === "cleanup-error") return async (...args) => {
        await target.release(...args);
        throw new Error("EIO: injected fallback cleanup failure");
      };
      return Reflect.get(target, key);
    }});
    try {
      const operation = bash.exec("identify -ping -format '%m %w %h %B' /input.png", {fs: provider, signal: controller.signal});
      if (mode === "cancel") await assert.rejects(operation, error => error === reason);
      else {
        const result = await operation;
        if (["short", "sequential", "no-info", "early-eof"].includes(mode)) {
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `PPM 1 1 ${bytes.length}`, ""]);
          assert.deepEqual(Buffer.concat(collected), bytes);
        } else {
          assert.notEqual(result.exitCode, 0);
          assert.equal(result.stdout, "");
          assert.match(result.stderr, /EIO/u);
        }
      }
      assert.equal(opened, 1);
      assert.equal(handles.size, 0);
      assert.equal(acquired, forgotten);
    } finally {await bash.dispose();}
  });
}

for (const sequential of [false, true]) {
  test(`non-PNG ping enforces exact and small input limits (${sequential ? "sequential" : "seekable"})`, async () => {
    for (const length of [0, 1, 7, 8, 9, 14, 65544, 65545]) {
      const bytes = Buffer.concat([Buffer.from("P6\n1 1\n255\nabc"), Buffer.alloc(length)]).subarray(0, length);
      const collected = [];
      const {backing, fs, reads, handles, bash} = await fixture(bytes, (_target, _count, data) => collected.push(Buffer.from(data)));
      const provider = new Proxy(fs, {get(target, key) {
        if (sequential && key === "fileInfo") return async (...args) => ({...await target.fileInfo(...args), seekable: false, wholeFile: false});
        if (sequential && key === "getattr") return async (...args) => ({...await target.getattr(...args), size: 0n});
        return Reflect.get(target, key);
      }});
      try {
        const exact = await bash.exec("identify -ping -format '%m %w %h' /input.png", {fs: provider, limits: {maxInputBytes: length}});
        const ordinary = await bash.exec("identify -format '%m %w %h' /input.png", {fs: backing});
        assert.deepEqual([exact.exitCode, exact.stdout], [ordinary.exitCode, ordinary.stdout]);
        assert.ok(!exact.stderr.includes("maxInputBytes"), exact.stderr);
        assert.deepEqual(Buffer.concat(collected), bytes);
        assert.equal(handles.size, 0);
        if (length > 0) {
          reads.length = 0;
          await assert.rejects(bash.exec("identify -ping /input.png", {fs: provider, limits: {maxInputBytes: length - 1}}), {limit: "maxInputBytes"});
          assert.ok(reads.reduce((total, [, size]) => total + size, 0) <= length);
          assert.equal(handles.size, 0);
        }
      } finally {await bash.dispose();}
    }
  });
}

test("non-PNG ping bounds temporary and retained memory with small allowances", async () => {
  for (const [length, maxMemoryBytes, succeeds] of [[14, 64, true], [16384, 50000, true], [131072, 1024, false], [14, 1, false]]) {
    const bytes = Buffer.concat([Buffer.from("P6\n1 1\n255\nabc"), Buffer.alloc(length - 14)]);
    const {fs, reads, handles, bash} = await fixture(bytes);
    try {
      const result = await bash.exec("identify -ping -format '%m %w %h' /input.png", {fs, limits: {maxMemoryBytes}});
      if (succeeds) assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "PPM 1 1", ""]);
      else {
        assert.notEqual(result.exitCode, 0);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /Memory budget/u);
      }
      assert.ok(reads.every(([, , size]) => size <= maxMemoryBytes));
      assert.equal(handles.size, 0);
    } finally {await bash.dispose();}
  }
});
