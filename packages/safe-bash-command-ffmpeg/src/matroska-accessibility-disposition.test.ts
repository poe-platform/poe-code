import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMkv } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";

// Native AAC fixture: the first audio track is default, the second hearing impaired.
const input = readFileSync(new URL("./fixtures/accessibility-audio.mkv", import.meta.url));
const source = parseMkv(input);
const packetHashes = [
  "191aef2a83911c49a1380d0d8da4ba9130ea6437c7e743160729d19123729c58",
  "26eae7a77abfc6b17741fbfe4d5a7bfb26d38fc0c9e3b4e039461793bb3ed29e"
];

// Accessibility flags were confirmed with FFmpeg n9.0.2-39-g7adfbe40dc-20261031;
// original/dub and accepted-but-unstored flags with FFmpeg 9.0.1.
for (const { value, flags } of [
  { value: undefined, flags: ["hearing_impaired"] },
  { value: "visual_impaired", flags: ["visual_impaired"] },
  { value: "original", flags: ["original"] },
  { value: "dub", flags: ["dub"] },
  // The media AST also supports Matroska's text-descriptions flag.
  { value: "descriptions", flags: ["descriptions"] },
  // FFmpeg accepts these AV_DISPOSITION names even though Matroska cannot store them.
  ...["lyrics", "karaoke", "clean_effects", "timed_thumbnails", "non_diegetic",
    "captions", "metadata", "dependent", "still_image", "multilayer"].map(value => ({ value, flags: [] })),
  { value: "+original-hearing_impaired", flags: ["original"] },
  { value: "original+descriptions-original", flags: ["descriptions"] },
  { value: "-hearing_impaired", flags: [] },
  { value: "+comment", flags: ["comment", "hearing_impaired"] },
  { value: "+forced-hearing_impaired", flags: ["forced"] },
  { value: "hearing_impaired+visual_impaired", flags: ["hearing_impaired", "visual_impaired"] },
  { value: "+visual_impaired-hearing_impaired-visual_impaired", flags: [] }
]) {
  it(`copies Matroska audio with disposition ${value ?? "unchanged"}`, async () => {
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/in.mkv", input);
    const options = ["-map", "0:a", "-c", "copy", ...(value === undefined ? [] : ["-disposition:a:1", value])];
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-i", "/in.mkv", ...options, "/out.mkv"],
      cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { errors.push(data); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const output = volume.readFileSync("/out.mkv") as Buffer;
    const tracks = parseMkv(output).tracks;
    const expected = [["default"], flags];
    assert.deepEqual(tracks.map(track => Object.keys(track.disposition ?? {}).filter(name => track.disposition![name]).sort()), expected);
    assert.deepEqual(tracks.map(track => track.samples.map(sample => Buffer.from(sample.data))),
      source.tracks.map(track => track.samples.map(sample => Buffer.from(sample.data))));
    assert.deepEqual(tracks.map(track => createHash("sha256").update(track.samples.map(sample =>
      `SHA256:${createHash("sha256").update(sample.data).digest("hex")}`).join("\n")).digest("hex")), packetHashes);
  });
}

it("removes a previously encoded dubbed disposition", async () => {
  const volume = Volume.fromJSON({});
  volume.writeFileSync("/in.mkv", input);
  for (const [index, value] of ["dub", "-dub"].entries()) {
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-i", index ? "/out0.mkv" : "/in.mkv", "-map", "0:a", "-c", "copy",
        "-disposition:a:1", value, `/out${index}.mkv`],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { errors.push(data); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const tracks = parseMkv(volume.readFileSync(`/out${index}.mkv`) as Buffer).tracks;
    assert.equal(tracks[1]!.disposition?.dub ?? 0, index ? 0 : 1);
    assert.deepEqual(tracks[1]!.samples.map(sample => sample.data), source.tracks[1]!.samples.map(sample => sample.data));
  }
});

it("rejects unknown disposition names without writing output", async () => {
  const volume = Volume.fromJSON({});
  volume.writeFileSync("/in.mkv", input);
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-i", "/in.mkv", "-map", "0:a", "-c", "copy", "-disposition:a:1", "original+unknown", "/out.mkv"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { errors.push(data); } }
  } as never, volume);
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.concat(errors).toString(), "ffmpeg: Unsupported disposition: original+unknown\n");
  assert.equal(volume.existsSync("/out.mkv"), false);
  assert.deepEqual(volume.readFileSync("/in.mkv"), input);
});
