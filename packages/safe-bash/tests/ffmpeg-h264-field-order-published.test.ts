import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Lossless x264, 8 frames at 64x48/6fps, full-range luma, constant 128 chroma.
// Each field encodes a distinct time index; setfield=tff/bff and x264
// tff=1/bff=1:pic-struct=1 agree with native decoded frame flags.
// Source hashes and the shared chronological-field hash were recorded with
// native FFmpeg; independently slicing even/odd source rows matched all bytes.
for (const [order, flag, sourceHash] of [
  ["tff", "T", "6ff93641f518f4b83f90db26263fb70ffbf36be51754b603e557f457ad2c7899"],
  ["bff", "B", "2584d852719c941df1747cda82bcee7154fe142f00685e69bada5c19fda76650"]
] as const) {
  test(`bundled ffmpeg retains decoded H.264 ${order} flags, pixels and field timing`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const input = readFileSync(new URL(`./fixtures/h264-field-order/${order}.mp4`, import.meta.url));
    await writeFuseFile(fs, "/in.mp4", input);
    const probe = await shell.exec("ffprobe -v error -select_streams v -show_entries stream=field_order -of json /in.mp4");
    assert.equal(probe.exitCode, 0, probe.stderr);
    assert.deepEqual(JSON.parse(probe.stdout).streams, [{ field_order: order === "tff" ? "tt" : "bb" }]);

    const decoded = await shell.exec("ffmpeg -y -i /in.mp4 -vf showinfo -pix_fmt gray -f rawvideo /source.raw");
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.deepEqual([...decoded.stderr.matchAll(/ i:([PTB]) /g)].map(match => match[1]), Array(8).fill(flag));
    const source = Buffer.from(await readFuseFile(fs, "/source.raw"));
    assert.equal(source.length, 8 * 64 * 48);
    assert.equal(createHash("sha256").update(source).digest("hex"), sourceHash);
    const expected = Buffer.concat(Array.from({ length: 16 }, (_, field) => {
      const parity = order === "tff" ? field % 2 : 1 - field % 2;
      const start = Math.floor(field / 2) * 64 * 48;
      return Buffer.concat(Array.from({ length: 24 }, (_, row) =>
        source.subarray(start + (row * 2 + parity) * 64, start + (row * 2 + parity + 1) * 64)));
    }));
    assert.equal(createHash("sha256").update(expected).digest("hex"),
      "879cc660c8bc8b3cf0a0297e9f91958db0ae54cc08efbf6dc50dde58180a731e");

    for (const filter of ["separatefields", `setfield=${order},separatefields`]) {
      const result = await shell.exec(`ffmpeg -y -i /in.mp4 -vf ${filter},showinfo -pix_fmt gray -f rawvideo /fields.raw`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/fields.raw")), expected, filter);
      assert.ok(result.stderr.includes("time_base: 1/24576, frame_rate: 12/1"), result.stderr);
      const frames = [...result.stderr.matchAll(/ n:\s*(\d+) pts:\s*(\d+) pts_time:\S+\s+duration:\s*(\d+) duration_time:\S+\s+.*? s:(\d+)x(\d+) i:([PTB]) /g)];
      assert.deepEqual(frames.map(match => match.slice(1)), Array.from({ length: 16 }, (_, i) =>
        [String(i), String(i * 2048), "2048", "64", "24", "P"]));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
  });
}

test("bundled ffmpeg keeps progressive H.264 B frames progressive after decoding", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in.mp4", readFileSync(new URL(
    "../../safe-bash-command-ffprobe/src/fixtures/mp4-ast/h264-b-frames.mp4", import.meta.url)));
  const result = await shell.exec("ffmpeg -y -i /in.mp4 -vf showinfo -pix_fmt gray -f rawvideo /out.raw");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual([...result.stderr.matchAll(/ i:([PTB]) /g)].map(match => match[1]), Array(20).fill("P"));
  assert.equal((await readFuseFile(fs, "/out.raw")).length, 20 * 64 * 48);
});
