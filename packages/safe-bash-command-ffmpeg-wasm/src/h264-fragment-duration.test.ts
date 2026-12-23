import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Native FFprobe 7.0.2 recordings: eight 8x6 H.264 frames at 7 fps, no B frames,
// four keyframe fragments. Stored sample spans differ from packet durations.
const { fixtures } = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/h264-fragment-clocks.json.gz", import.meta.url))).toString()) as {
  fixtures: { name: string; base64: string; packets: object[]; streams: object[] }[];
};

for (const fixture of fixtures) test(`probes native H.264 packet clocks: ${fixture.name}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from(fixture.base64, "base64");
  await writeFuseFile(fs, "/in.mp4", input);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", args: ["-v", "error", "-show_data_hash", "sha256", "-show_entries",
      "stream=index,codec_name,width,height,time_base,start_time,duration,nb_frames:packet=pts,dts,duration,pts_time,dts_time,duration_time,flags,data_hash", "-of", "json", "/in.mp4"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const probe = JSON.parse(stdout);
  assert.deepEqual(probe.packets, fixture.packets);
  assert.deepEqual(probe.streams, fixture.streams);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
});

test('keeps H.264 fragment sample spans when stream copying', async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fragmented = fixtures.find(fixture => fixture.name === 'clock-700-fragmented')!;
  const plain = fixtures.find(fixture => fixture.name === 'clock-700-plain')!;
  await writeFuseFile(fs, '/in.mp4', Buffer.from(fragmented.base64, 'base64'));
  let stdout = '', stderr = '';
  const context = { fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  };
  const copied = await createFfmpegCommand().execute({ ...context, command: 'ffmpeg',
    args: ['-v', 'error', '-i', '/in.mp4', '-c', 'copy', '-video_track_timescale', '700', '-movie_timescale', '700', '/out.mp4'] });
  assert.equal(copied.exitCode, 0, stderr);
  const probed = await createFfprobeCommand().execute({ ...context, command: 'ffprobe',
    args: ['-v', 'error', '-show_data_hash', 'sha256', '-show_entries',
      'stream=index,codec_name,width,height,time_base,start_time,duration,nb_frames:packet=pts,dts,duration,pts_time,dts_time,duration_time,flags,data_hash', '-of', 'json', '/out.mp4'] });
  assert.equal(probed.exitCode, 0, stderr);
  const probe = JSON.parse(stdout);
  assert.deepEqual(probe.packets, plain.packets);
  assert.deepEqual(probe.streams, plain.streams);
});
