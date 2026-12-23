import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseMp4 } from "@poe-code/mp4-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2: two distinct H.264 tracks, Alpha (eng, default) and Beta (fra).
// Beta starts at 0.25s; both track clocks are 12000. Native output enables the
// first mapped video if none is default. Check tkhd independently of parseMp4.
const input = readFileSync(new URL("./fixtures/ffmpeg-video-default.mp4", import.meta.url));
const source = parseMp4(input);

function trackFlags(bytes: Buffer): number[] {
  const flags: number[] = [];
  const visit = (start: number, end: number): void => {
    for (let offset = start; offset < end;) {
      const size = bytes.readUInt32BE(offset);
      assert.ok(size >= 8 && offset + size <= end);
      const type = bytes.toString("ascii", offset + 4, offset + 8);
      if (type === "moov" || type === "trak") visit(offset + 8, offset + size);
      if (type === "tkhd") flags.push(bytes.readUIntBE(offset + 9, 3));
      offset += size;
    }
  };
  visit(0, bytes.length);
  return flags;
}

test("bundled ffmpeg enables MP4 video in output mapping order when no default remains", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in.mp4", input);
  assert.deepEqual(trackFlags(input), [3, 2]);
  assert.notDeepEqual(source.tracks[0]!.samples[0]!.data, source.tracks[1]!.samples[0]!.data);

  for (const [options, order, flags] of [
    ["-map 0:v:1", [1], [3]],
    ["-map 0:v -disposition:v 0", [0, 1], [3, 2]],
    ["-map 0:v:1 -map 0:v:0 -disposition:v 0", [1, 0], [3, 2]],
    ["-map 0:v -disposition:v:0 0 -disposition:v:1 default", [0, 1], [2, 3]],
    ["-map 0:v:1 -map 0:v:0", [1, 0], [2, 3]],
    ["", [0], [3]]
  ] as const) {
    const result = await shell.exec(`ffmpeg -v error -y -i /in.mp4 ${options} -c copy -video_track_timescale 12000 /out.mp4`);
    assert.equal(result.exitCode, 0, `${options}: ${result.stderr}`);
    assert.equal(result.stderr, "", options);
    const output = Buffer.from(await readFuseFile(fs, "/out.mp4"));
    assert.deepEqual(trackFlags(output), flags, options);
    const actual = parseMp4(output).tracks;
    assert.deepEqual(actual.map(track => [track.width, track.height, track.language, track.handlerName]),
      order.map(index => {
        const track = source.tracks[index]!;
        return [track.width, track.height, track.language, track.handlerName];
      }), options);
    assert.deepEqual(actual.map(track => track.samples.map(sample => sample.data)),
      order.map(index => source.tracks[index]!.samples.map(sample => sample.data)), options);
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
});
