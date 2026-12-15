import assert from "node:assert/strict";
import test from "node:test";
import {crc32, deflateSync} from "node:zlib";
import {createMemoryFuseFileSystem, readFuseFile, renameFusePath, writeFuseFile} from "@poe-code/safe-fs";
import {RustWasmBash} from "./index.js";

function chunk(kind, data = Buffer.alloc(0)) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(kind, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

function png(count) {
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.from("00000001000000010806000000", "hex")),
    ...Array(count).fill(chunk("vpAg", Buffer.alloc(4))),
    chunk("IDAT", deflateSync(Buffer.from([0, 255, 0, 0, 255]))), chunk("IEND"),
  ]);
}

const command = "identify -ping -format '%m %w %h %z %n\\n' /input.png";

for (const count of [0, 10, 100, 500]) {
  test(`PNG ping batches ${count} ancillary chunk headers`, async (t) => {
    const bytes = png(count);
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/input.png", bytes);
    const reads = [];
    const fs = {...backing, async read(...args) {
      const data = await backing.read(...args);
      reads.push([args[2], data.length, args[3]]);
      return data;
    }};
    const bash = new RustWasmBash({fs, cwd: "/", forceNative: true});
    try {
      const result = await bash.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "PNG 1 1 8 1\n", ""]);
      assert.equal(bash._companion, null);
      t.diagnostic(`${reads.length} physical reads, ${reads.reduce((total, [, length]) => total + length, 0)} bytes`);
      assert.ok(reads.length <= 7 + Math.ceil(count * 16 / 4096), `${count} chunks needed ${reads.length} reads`);
      assert.ok(reads.every(([, , requested]) => requested <= 4096));
      assert.ok(reads.reduce((total, [, length]) => total + length, 0) <= bytes.length);
      assert.deepEqual(Buffer.from(await readFuseFile(backing, "/input.png")), bytes);
    } finally { await bash.dispose(); }
  });
}

for (const mode of ["exact-budget", "exhausted-budget", "short", "overread", "replacement", "cancel", "read-error", "low-memory"]) {
  test(`PNG chunk windows preserve ${mode} and release the operand`, async () => {
    const bytes = png(500);
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/input.png", bytes);
    const controller = new AbortController();
    const reason = new Error("cancel PNG window");
    let opened = 0, released = 0, readBytes = 0, windows = 0;
    const fs = {...backing,
      async open(...args) { const fh = await backing.open(...args); opened++; return fh; },
      async release(...args) { released++; return backing.release(...args); },
      async read(ino, fh, offset, size, options) {
        if (mode === "low-memory") assert.ok(size <= 64);
        if (size > 17) {
          windows++;
          if (mode === "read-error") throw new Error("EIO: PNG window unavailable");
          if (mode === "replacement" && windows === 1) {
            await renameFusePath(backing, "/input.png", "/old.png");
            await writeFuseFile(backing, "/input.png", Buffer.from("replacement"));
          }
        }
        const data = await backing.read(ino, fh, offset, mode === "short" ? Math.min(size, 3) : size, options);
        readBytes += data.length;
        if (size > 17 && mode === "cancel") controller.abort(reason);
        return size > 17 && mode === "overread" ? Buffer.concat([data, Buffer.alloc(1)]) : data;
      },
    };
    const bash = new RustWasmBash({fs, cwd: "/", forceNative: true});
    const maxInputBytes = mode === "exact-budget" ? 4053 : mode === "exhausted-budget" ? 4052 : bytes.length;
    try {
      const execution = bash.exec(command, {signal: controller.signal, limits: {
        maxInputBytes, ...(mode === "low-memory" ? {maxMemoryBytes: 64} : {}),
      }});
      if (mode === "cancel") await assert.rejects(execution, error => error === reason);
      else if (mode === "exhausted-budget") await assert.rejects(execution, /maxInputBytes/);
      else {
        const result = await execution;
        if (mode === "overread" || mode === "read-error") {
          assert.notEqual(result.exitCode, 0);
          assert.equal(result.stdout, "");
          assert.match(result.stderr, /EIO/);
        } else assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "PNG 1 1 8 1\n", ""]);
      }
      assert.ok(readBytes <= maxInputBytes, `${readBytes} bytes exceeded ${maxInputBytes}`);
      assert.equal(opened, 1);
      assert.equal(released, opened);
      if (!["exact-budget", "exhausted-budget", "low-memory"].includes(mode)) assert.ok(windows > 0);
      assert.deepEqual(Buffer.from(await readFuseFile(backing, mode === "replacement" ? "/old.png" : "/input.png")), bytes);
    } finally { await bash.dispose(); }
  });
}

for (const corrupt of [false, true]) {
  test(`PNG windows retain late metadata and ${corrupt ? "ignore bad ancillary CRCs" : "validate CRCs"}`, async () => {
    const original = png(500);
    const density = chunk("pHYs", Buffer.from([0, 0, 39, 16, 0, 0, 39, 16, 1]));
    if (corrupt) density[density.length - 1] ^= 1;
    const bytes = Buffer.concat([original.subarray(0, -12), density, chunk("IEND")]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.png", bytes);
    const bash = new RustWasmBash({fs, cwd: "/", forceNative: true});
    try {
      const result = await bash.exec("identify -ping -format '%x %B' /input.png");
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${corrupt ? 72 : 100} ${bytes.length}`, ""]);
    } finally { await bash.dispose(); }
  });
}

test("PNG windows still reject unknown critical chunks", async () => {
  const original = png(500);
  const bytes = Buffer.concat([original.subarray(0, -12), chunk("VpAg"), chunk("IEND")]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.png", bytes);
  const bash = new RustWasmBash({fs, cwd: "/", forceNative: true});
  try {
    const result = await bash.exec(command);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Unsupported PNG critical chunk/);
  } finally { await bash.dispose(); }
});

test("PNG windows still reject critical chunk CRC errors", async () => {
  const original = png(500);
  const palette = chunk("PLTE", Buffer.from([255, 0, 0]));
  palette[palette.length - 1] ^= 1;
  const bytes = Buffer.concat([original.subarray(0, 8033), palette, original.subarray(8033)]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.png", bytes);
  const bash = new RustWasmBash({fs, cwd: "/", forceNative: true});
  try {
    const result = await bash.exec(command);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /critical chunk CRC mismatch/);
  } finally { await bash.dispose(); }
});
