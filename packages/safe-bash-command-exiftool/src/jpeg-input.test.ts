import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readJpegMetadata } from "./jpeg-input.js";
import { Resources } from "./resources.js";

test("JPEG metadata acquisition handles short reads, fill markers, trailers and other formats without duplicate reads", async () => {
  const fs = createMemoryFuseFileSystem();
  const signal = new AbortController().signal;
  const read = fs.read.bind(fs);
  let acquired = 0;
  fs.read = async (ino, fh, offset, size, options) => {
    const bytes = await read(ino, fh, offset, Math.min(size, 3), options);
    acquired += bytes.length;
    return bytes;
  };
  try {
    const prefix = [255, 216, 255, 255, 1, 255, 218, 0, 2];
    for (const [input, expected] of [
      [[...prefix, 12, 34, 56, 255, 217], [...prefix, 255, 217]],
      [[255, 216, 255, 217], [255, 216, 255, 217]],
      [[...prefix, 12, 255, 217, 0, 0], [...prefix, 12, 255, 217, 0, 0]],
      [[1, 2, 3, 4, 5], [1, 2, 3, 4, 5]],
    ]) {
      await writeFuseFile(fs, "/input", new Uint8Array(input!));
      const resolved = await resolveFusePath(fs, "/input");
      acquired = 0;
      try {
        assert.deepEqual(await readJpegMetadata(fs, "/input", resolved, new Resources({ signal })), new Uint8Array(expected!));
        assert.equal(acquired, expected!.length);
      } finally { await resolved.forget(); }
    }
    for (const input of [[255, 216, 255, 237, 0, 20, 255, 217], [255, 216, 1, 2, 255, 217]]) {
      await writeFuseFile(fs, "/input", new Uint8Array(input));
      const resolved = await resolveFusePath(fs, "/input");
      try { await assert.rejects(readJpegMetadata(fs, "/input", resolved, new Resources({ signal })), /JPEG/); }
      finally { await resolved.forget(); }
    }
  } finally { await fs.destroy(); }
});

test("JPEG metadata acquisition admits reads before allocation and releases handles on failure", async () => {
  const fs = createMemoryFuseFileSystem();
  const signal = new AbortController().signal;
  await writeFuseFile(fs, "/input", new Uint8Array([255, 216, 255, 217]));
  const resolved = await resolveFusePath(fs, "/input");
  const read = fs.read.bind(fs), release = fs.release.bind(fs);
  let reads = 0, releases = 0;
  fs.read = async (...args) => { reads++; return read(...args); };
  fs.release = async (...args) => { releases++; return release(...args); };
  try {
    for (const limit of ["maxWork", "maxRetainedBytes", "maxDecodedBytes"] as const) {
      await assert.rejects(readJpegMetadata(fs, "/input", resolved, new Resources({ signal, [limit]: 0 })), /budget/);
    }
    assert.equal(reads, 0);
    assert.equal(releases, 3);
    const controller = new AbortController(), reason = new Error("cancel metadata acquisition");
    fs.read = async (...args) => { controller.abort(reason); return read(...args); };
    await assert.rejects(readJpegMetadata(fs, "/input", resolved, new Resources({ signal: controller.signal })), error => error === reason);
    assert.equal(releases, 4);
  } finally { await resolved.forget(); await fs.destroy(); }
});
