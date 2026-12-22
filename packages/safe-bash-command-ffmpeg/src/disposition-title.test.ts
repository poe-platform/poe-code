import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMkv, serializeMkv } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 fixture and recorded expectations: video, Voice/eng audio,
// Description/fra audio, and a forced subtitle. Inspect stored EBML flags
// independently of the media parser used by the command.
const input = readFileSync(new URL("./fixtures/title-dispositions.mkv", import.meta.url));
const source = parseMkv(input);
const originalFlags = [
  { default: 1, forced: 0, original: 1 },
  { default: 1, forced: 0, hearing_impaired: 1 },
  { default: 0, forced: 0, original: 0, visual_impaired: 1, comment: 1 },
  { default: 0, forced: 1, hearing_impaired: 1 }
];

function storedFlags(bytes: Buffer): Record<string, number>[] {
  const tracks: Record<string, number>[] = [];
  const names: Record<number, string> = {
    0x88: "default", 0x55aa: "forced", 0x55ab: "hearing_impaired",
    0x55ac: "visual_impaired", 0x55ad: "descriptions", 0x55ae: "original", 0x55af: "comment"
  };
  const walk = (start: number, end: number, flags?: Record<string, number>) => {
    for (let pos = start; pos < end;) {
      let length = 1;
      while (length <= 4 && !(bytes[pos]! & (0x80 >> (length - 1)))) length++;
      assert.ok(length <= 4 && pos + length <= end);
      const id = bytes.readUIntBE(pos, length);
      pos += length;
      length = 1;
      while (length <= 8 && !(bytes[pos]! & (0x80 >> (length - 1)))) length++;
      assert.ok(length <= 8 && pos + length <= end);
      let size = bytes[pos]! & (0xff >> length);
      for (let i = 1; i < length; i++) size = size * 256 + bytes[pos + i]!;
      pos += length;
      const stop = pos + size;
      assert.ok(stop <= end);
      if (id === 0xae) {
        flags = { default: 1, forced: 0 };
        tracks.push(flags);
      }
      if (flags && names[id]) flags[names[id]] = bytes.readUIntBE(pos, size);
      if ([0x18538067, 0x1654ae6b, 0xae].includes(id)) walk(pos, stop, flags);
      pos = stop;
    }
  };
  walk(0, bytes.length);
  return tracks;
}

for (const [selector, order, forced] of [
  ["a:m:title:Description", [0, 1, 2, 3], [0, 0, 1, 1]],
  ["a:m:title", [0, 1, 2, 3], [0, 1, 1, 1]],
  ["a:m:title:Description", [2, 1], [1, 0]],
  ["m:title:Description", [0, 1, 2, 3], [0, 0, 1, 1]],
  ["v:m:title:Description", [0, 1, 2, 3], [0, 0, 0, 1]],
  ["a:m:title:Absent", [0, 1, 2, 3], [0, 0, 0, 1]],
  ["v:m:title", [0, 1, 2, 3], [0, 0, 0, 1]],
  ["a:m:language:fra", [0, 1, 2, 3], [0, 0, 1, 1]],
  ["a:1", [0, 1, 2, 3], [0, 0, 1, 1]],
  ["0", [2, 1], [1, 0]]
] as const) {
  it(`matches disposition ${selector} in output order ${order.join(",")}`, async () => {
    const volume = Volume.fromJSON({ "/in.mkv": input });
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-i", "/in.mkv", ...order.flatMap(index => ["-map", `0:${index}`]),
        "-c", "copy", `-disposition:${selector}`, "+forced", "/out.mkv"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const output = volume.readFileSync("/out.mkv") as Buffer;
    assert.deepEqual(storedFlags(output), order.map((index, ordinal) => ({
      ...originalFlags[index], forced: forced[ordinal]
    })));
    const tracks = parseMkv(output).tracks;
    assert.deepEqual(tracks.map(track => track.metadata?.title), order.map(index => source.tracks[index]!.metadata?.title));
    assert.deepEqual(tracks.map(track => track.samples.map(sample => sample.data)),
      order.map(index => source.tracks[index]!.samples.map(sample => sample.data)));
  });
}

it("matches title metadata in the synchronous disposition path", () => {
  const bytes = serializeMkv({ ...source, tracks: [source.tracks[2]!] });
  const volume = Volume.fromJSON({ "/in.mkv": Buffer.from(bytes) });
  assert.equal(evalSyncFfmpeg(["-i", "/in.mkv", "-c", "copy",
    "-disposition:a:m:title:Description", "+forced", "/out.mkv"], undefined,
  path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
  (path, data) => { volume.writeFileSync(path, data); return true; }), "");
  assert.deepEqual(storedFlags(volume.readFileSync("/out.mkv") as Buffer), [{ ...originalFlags[2], forced: 1 }]);
});
