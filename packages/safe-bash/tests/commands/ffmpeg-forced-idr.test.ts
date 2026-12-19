import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand, createFfprobeCommand } from "../../src/commands/ffmpeg/index.js";
import type { CommandDefinition } from "../../src/contracts/index.js";
import { fixture } from "./helpers.js";

const input = Buffer.concat(Array.from({ length: 8 }, (_, i) =>
  Buffer.concat([Buffer.alloc(1024, 16 + 12 * i), Buffer.alloc(512, 128)])));
const args = ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv420p",
  "-video_size", "32x32", "-framerate", "4", "-i", "/in"];

for (const codec of ["libx264", "h264"]) {
  test(`bundled ffmpeg ${codec} accepts forced-idr and emits a forced IDR at the third display frame`, async t => {
    const fs = await fixture({ "/in": input });
    t.after(() => fs.destroy());
    const result = await execute(createFfmpegCommand(), [...args,
      "-c:v", codec, "-forced-idr", "1", "/control.mp4",
      "-c:v", codec, "-forced-idr", "1", "-force_key_frames", "0.5", "/forced.mp4"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    const control = await frames(fs, "/control.mp4");
    const forced = await frames(fs, "/forced.mp4");
    assert.equal(control.length, 8);
    assert.equal(forced.length, 8);
    assert.equal(control[2]!.idr, false);
    assert.deepEqual(forced[2], { pts: 0.5, sync: true, idr: true });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

test("bundled ffmpeg keeps standard keyframes for false and scopes forced-idr to each output", async t => {
  const fs = await fixture({ "/in": input });
  t.after(() => fs.destroy());
  const options = ["-c:v", "libx264", "-x264-params", "open-gop=1:min-keyint=1:scenecut=0", "-force_key_frames", "0.5"];
  const result = await execute(createFfmpegCommand(), [...args,
    ...options, "-forced-idr", "1", "/idr.mp4",
    ...options, "-forced-idr", "0", "/standard.mp4",
    ...options, "/default.mp4"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual((await frames(fs, "/idr.mp4"))[2], { pts: 0.5, sync: true, idr: true });
  for (const path of ["/standard.mp4", "/default.mp4"]) {
    assert.deepEqual((await frames(fs, path))[2], { pts: 0.5, sync: true, idr: false }, path);
  }
});

for (const value of ["bad", "2", "0.5"]) {
  test(`bundled ffmpeg rejects invalid forced-idr=${JSON.stringify(value)} without replacing output`, async t => {
    const fs = await fixture({ "/in": input, "/out.mp4": "keep" });
    t.after(() => fs.destroy());
    const result = await execute(createFfmpegCommand(), [...args, "-c:v", "libx264", "-forced-idr", value, "/out.mp4"], fs);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("forced-idr"), result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out.mp4")).toString(), "keep");
  });
}

test("bundled ffmpeg rejects a missing forced-idr value before writing output", async t => {
  const fs = await fixture({ "/in": input, "/out.mp4": "keep" });
  t.after(() => fs.destroy());
  const result = await execute(createFfmpegCommand(), [...args, "/out.mp4", "-forced-idr"], fs);
  assert.notEqual(result.exitCode, 0);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out.mp4")).toString(), "keep");
});

test("bundled ffmpeg retains frame selection and input limits with forced-idr", async t => {
  const fs = await fixture({ "/in": input });
  t.after(() => fs.destroy());
  const encode = [...args, "-c:v", "libx264", "-forced-idr", "1", "-force_key_frames", "0.5", "-frames:v", "4", "/out.mp4"];
  const result = await execute(createFfmpegCommand(), encode, fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await frames(fs, "/out.mp4")).length, 4);
  const limited = await execute(createFfmpegCommand({ limits: { maxInputBytes: 1024 } }), encode, fs);
  assert.notEqual(limited.exitCode, 0);
  assert.ok(limited.stderr.includes("input limit exceeded"), limited.stderr);
});

async function frames(fs: Awaited<ReturnType<typeof fixture>>, path: string) {
  const probe = await execute(createFfprobeCommand(), ["-v", "error", "-select_streams", "v", "-show_packets",
    "-show_entries", "packet=pts_time,pos,size,flags", "-of", "json", path], fs);
  assert.equal(probe.exitCode, 0, probe.stderr);
  const bytes = Buffer.from(await readFuseFile(fs, path));
  const packets = JSON.parse(probe.stdout).packets as { pts_time: string; pos: string; size: string; flags: string }[];
  return packets.map(packet => {
    const end = Number(packet.pos) + Number(packet.size);
    const nals: number[] = [];
    for (let offset = Number(packet.pos); offset < end;) {
      const length = bytes.readUInt32BE(offset);
      assert.ok(length > 0 && offset + 4 + length <= end);
      nals.push(bytes[offset + 4]! & 31);
      offset += 4 + length;
    }
    return { pts: Number(packet.pts_time), sync: packet.flags.includes("K"), idr: nals.includes(5) };
  }).sort((a, b) => a.pts - b.pts);
}

async function execute(command: CommandDefinition, args: string[], fs: Awaited<ReturnType<typeof fixture>>) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({ command: command.name, args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}
