import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs";
import {RustWasmBash} from "./index.js";

// ImageMagick 7.1.2-37: magick -size 4096x4096 xc:white -type bilevel -compress group4.
// Recorded identify -ping output: TIFF 4096 4096 1 1\n.
const original = Buffer.from("SUkqABIEAAAmoD4FoN/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////wAQAQAA0AAAEDAAEAAAAAEAAAAQEDAAEAAAAAEAAAAgEDAAEAAAABAAAAAwEDAAEAAAAEAAAABgEDAAEAAAABAAAACgEDAAEAAAABAAAAEQEEAAEAAAAIAAAAEgEDAAEAAAABAAAAFQEDAAEAAAABAAAAFgEDAAEAAAAAEAAAFwEEAAEAAAAJBAAAHAEDAAEAAAABAAAAKQEDAAIAAAAAAAEAAAAAAA==", "base64");
const command = "identify -ping -format '%m %w %h %z %n\\n' /input.tiff";

async function fixture(bytes = original, maxInputBytes = 2048, onRead) {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/input.tiff", bytes);
  const handles = new Set();
  const fs = new Proxy(backing, {get(target, key) {
    if (key === "read") return async (...args) => {
      const data = await target.read(...args);
      onRead?.();
      return data;
    };
    if (["open", "openSnapshot", "openReadRange"].includes(key) && target[key]) return async (...args) => {
      const fh = await target[key](...args);
      handles.add(fh);
      return fh;
    };
    if (key === "release") return async (ino, fh, options) => {
      await target.release(ino, fh, options);
      handles.delete(fh);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  const bash = new RustWasmBash({cwd: "/", forceNative: true,
    limits: {maxInputBytes, maxMemoryBytes: 64 * 1024}});
  return {backing, fs, handles, bash};
}

test("TIFF metadata admits encoded input independently of RGBA dimensions", async () => {
  assert.equal(original.length, 1204);
  const {backing, fs, handles, bash} = await fixture();
  try {
    const result = await bash.exec(command, {fs});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "TIFF 4096 4096 1 1\n", ""]);
    assert.equal(bash._companion, null);
    assert.equal(handles.size, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(backing, "/input.tiff")), original);
    const decode = await bash.exec("convert /input.tiff /output.ppm", {fs});
    assert.notEqual(decode.exitCode, 0);
    assert.ok(decode.stderr.includes("memory budget"), decode.stderr);
    assert.equal(handles.size, 0);
  } finally {await bash.dispose();}
});

test("TIFF metadata keeps the encoded input limit and releases failed reads", async () => {
  const {fs, handles, bash} = await fixture(original, original.length - 1);
  try {
    await assert.rejects(bash.exec(command, {fs}), error => error.limit === "maxInputBytes");
    assert.equal(handles.size, 0);
  } finally {await bash.dispose();}
});

test("TIFF metadata rejects truncated directories and invalid dimensions", async () => {
  const directory = original.readUInt32LE(4);
  const zeroWidth = Buffer.from(original);
  zeroWidth.writeUInt16LE(0, directory + 10);
  const missingWidth = Buffer.from(original);
  missingWidth.writeUInt16LE(255, directory + 2);
  const invalidOffset = Buffer.from(original);
  invalidOffset.writeUInt32LE(3, directory + 2 + 2 * 12 + 4);
  invalidOffset.writeUInt32LE(0xfffffffe, directory + 2 + 2 * 12 + 8);
  const invalidDirectory = Buffer.from(original);
  invalidDirectory.writeUInt32LE(0, 4);
  for (const bytes of [original.subarray(0, directory + 1), original.subarray(0, -1),
    zeroWidth, missingWidth, invalidOffset, invalidDirectory, Buffer.from("49492a00080000000000", "hex")]) {
    const {fs, handles, bash} = await fixture(bytes);
    try {
      const result = await bash.exec(command, {fs});
      assert.notEqual(result.exitCode, 0);
      assert.equal(result.stdout, "");
      if (bytes.length === 10) assert.ok(result.stderr.includes("Invalid TIFF dimensions"), result.stderr);
      assert.equal(handles.size, 0);
    } finally {await bash.dispose();}
  }
});

test("TIFF metadata cancellation releases the retained input handle", async () => {
  const controller = new AbortController();
  const reason = new Error("stop TIFF metadata read");
  const {fs, handles, bash} = await fixture(original, 2048, () => controller.abort(reason));
  try {
    await assert.rejects(bash.exec(command, {fs, signal: controller.signal}), error => error === reason);
    assert.equal(handles.size, 0);
  } finally {await bash.dispose();}
});

test("TIFF metadata reads big-endian SHORT and LONG fields", async () => {
  const bytes = Buffer.from(original);
  const directory = bytes.readUInt32LE(4);
  bytes.write("MM", 0);
  bytes.writeUInt16BE(42, 2);
  bytes.writeUInt32BE(directory, 4);
  const count = original.readUInt16LE(directory);
  bytes.writeUInt16BE(count, directory);
  for (let at = directory + 2; at < directory + 2 + count * 12; at += 12) {
    const kind = original.readUInt16LE(at + 2);
    const length = original.readUInt32LE(at + 4);
    bytes.writeUInt16BE(original.readUInt16LE(at), at);
    bytes.writeUInt16BE(kind, at + 2);
    bytes.writeUInt32BE(length, at + 4);
    if (kind === 3) {
      for (let i = 0; i < length; i++) bytes.writeUInt16BE(original.readUInt16LE(at + 8 + i * 2), at + 8 + i * 2);
    } else bytes.writeUInt32BE(original.readUInt32LE(at + 8), at + 8);
  }
  const {fs, handles, bash} = await fixture(bytes);
  try {
    const result = await bash.exec(command, {fs});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "TIFF 4096 4096 1 1\n", ""]);
    assert.equal(handles.size, 0);
  } finally {await bash.dispose();}
});
