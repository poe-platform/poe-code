import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMkv, parseMp4, createSyntheticMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand, createFfprobeCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Native FFmpeg 7.0.2: video/subtitle have no language tag; audio is eng/fra.
const input = readFileSync(new URL("./fixtures/language-map.mkv", import.meta.url));
const source = parseMkv(input).tracks;
for (const [maps, selected] of [
  [["0:m:language"], [1, 2]],
  [["0:m:language:und"], []],
  [["0:v", "0:m:language:und?"], [0]],
  [["0", "-0:m:language"], [0, 3]],
  [["0", "-0:m:language:und?"], [0, 1, 2, 3]],
  [["0", "-0:m:language:zzz"], [0, 1, 2, 3]],
  [["0", "-0:a:9"], [0, 1, 2, 3]],
  [["0", "-0:m:language:zzz?"], [0, 1, 2, 3]],
  [["0", "-0:a:9?"], [0, 1, 2, 3]],
  [["0:a:1", "0:v", "-0:m:language:zzz", "-0:a:9"], [2, 0]],
  [["0:a:0", "-0:m:language:fra"], [1]],
  [["0:m:language:zzz"], []],
  [["0:a:9"], []],
  [["-0:m:language:fra", "0"], []],
  [["-0:m:language:zzz", "0"], []],
  [["-0:a:9", "0"], []],
  [["0:a:9?", "-0:m:language:zzz", "0"], []],
  [["0:m:language:fra"], [2]],
  [["0:a:m:language:eng"], [1]],
  [["0:a:m:language"], [1, 2]],
  [["0:m:LANGUAGE"], [1, 2]],
  [["0:m:language:fra", "0:v", "0:m:language:eng"], [2, 0, 1]],
  [["0", "-0:m:language:fra"], [0, 1, 3]],
  [["0:a", "-0:m:language:eng", "0:m:language:eng"], [2, 1]]
] as const) {
  it(`maps actual input language tags with ${maps.join(" ")}`, async () => {
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/in", input);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-i", "/in", ...maps.flatMap(map => ["-map", map]), "-c", "copy", "-f", "matroska", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (selected.length === 0) {
      assert.equal(result.exitCode, 234, stderr);
      assert.ok(stderr.includes("matches no streams"), stderr);
      assert.equal(volume.existsSync("/out"), false);
      return;
    }
    assert.equal(result.exitCode, 0, stderr);
    const tracks = parseMkv(volume.readFileSync("/out") as Buffer).tracks;
    assert.deepEqual(tracks.map(track => [track.type, track.language, track.metadata?.title]),
      selected.map(index => [source[index]!.type, source[index]!.language, source[index]!.metadata?.title]));
    assert.deepEqual(tracks.map(track => track.samples.map(sample => sample.data)),
      selected.map(index => source[index]!.samples.map(sample => sample.data)));
  });
}

for (const [selector, selected] of [["m:language", [1, 2]], ["m:language:und", []], ["m:language:fra", [2]]] as const) {
  it(`keeps ffprobe language selection consistent for ${selector}`, async () => {
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/in", input);
    let stdout = "", stderr = "";
    const result = await executeWithVolume(createFfprobeCommand(), {
      args: ["-v", "error", "-select_streams", selector, "-show_entries", "stream=index", "-of", "json", "/in"],
      command: "ffprobe", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(JSON.parse(stdout).streams.map((stream: { index: number }) => stream.index), selected);
  });
}

it("retains MP4's declared und language tag in input maps", async () => {
  const volume = Volume.fromJSON({});
  volume.writeFileSync("/in.mp4", createSyntheticMp4({ frameCount: 1, includeAudio: false }));
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-i", "/in.mp4", "-map", "0:m:language:und", "-c", "copy", "/out.mp4"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(parseMp4(volume.readFileSync("/out.mp4") as Buffer).tracks.map(track => track.language), ["und"]);
});
