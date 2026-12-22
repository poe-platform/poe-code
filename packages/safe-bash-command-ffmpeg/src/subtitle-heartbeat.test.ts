import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMkv } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/subtitle-heartbeat.json" with { type: "json" };

// FFmpeg 7.0.2-static, 2 fps H.264 with GOP 2/4 and one 20-second SRT cue.
// Each recorded result was identical over 20 runs; tests never invoke FFmpeg.
async function run(inputHex: string, heartbeat: string[] = [], options: {
  fix?: boolean; copy?: boolean; maps?: string[]; limits?: { maxOutputBytes?: number; maxMemoryBytes?: number };
  signal?: AbortSignal; extraInputs?: string[];
} = {}) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(inputHex, "hex") });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: {
    maxCpuMs: 2000, maxMemoryBytes: 16 * 1024 * 1024, maxOutputBytes: 262144, ...options.limits
  } }), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", ...(options.fix === false ? [] : ["-fix_sub_duration"]), "-i", "/in",
      ...(options.extraInputs ?? []), ...(options.maps ?? ["-map", "0:v", "-map", "0:s"]), "-c:v", "copy", "-c:s", options.copy ? "copy" : "srt",
      ...heartbeat, "-t", "6", "-bitexact", "-f", "matroska", "/out"],
    cwd: "/", env: {}, signal: options.signal ?? new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  return { result, stderr, volume };
}
function cues(volume: Volume) {
  return parseMkv(volume.readFileSync("/out") as Buffer).tracks.filter(track => track.type === "subtitle")
    .flatMap(track => track.samples.map(sample => [sample.pts / track.timescale, sample.duration / track.timescale,
      new TextDecoder().decode(sample.data)]));
}
for (const fixture of fixtures) {
  for (const heartbeat of [false, true]) {
    it(`${fixture.keyframeSeconds}s keyframes ${heartbeat ? "split" : "leave buffered"} the subtitle`, async () => {
      const { result, stderr, volume } = await run(fixture.inputHex, heartbeat ? ["-fix_sub_duration_heartbeat:v"] : []);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(cues(volume), fixture.expected[heartbeat ? 1 : 0]);
      assert.equal(parseMkv(volume.readFileSync("/out") as Buffer).tracks.find(track => track.type === "video")!.samples.length, 12);
    });
  }
}
it("heartbeat selects the mapped output video ordinal", async () => {
  const { result, stderr, volume } = await run(fixtures[0]!.inputHex, ["-fix_sub_duration_heartbeat:1"], {
    maps: ["-map", "0:s", "-map", "0:v"]
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(cues(volume), fixtures[0]!.expected[1]);
});
for (const selector of ["s", "v:1"]) {
  it(`heartbeat on ${selector} does not flush subtitles`, async () => {
    const { result, stderr, volume } = await run(fixtures[0]!.inputHex, [`-fix_sub_duration_heartbeat:${selector}`]);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(cues(volume), []);
  });
}
for (const options of [{ fix: false }, { copy: true }]) {
  it(`heartbeat preserves ${options.fix === false ? "unfixed" : "copied"} subtitles`, async () => {
    const control = await run(fixtures[0]!.inputHex, [], options);
    const heartbeat = await run(fixtures[0]!.inputHex, ["-fix_sub_duration_heartbeat:v"], options);
    assert.equal(control.result.exitCode, 0, control.stderr);
    assert.equal(heartbeat.result.exitCode, 0, heartbeat.stderr);
    assert.deepEqual(cues(heartbeat.volume), cues(control.volume));
  });
}
it("heartbeat retains the output limit", async () => {
  const { result, stderr, volume } = await run(fixtures[0]!.inputHex, ["-fix_sub_duration_heartbeat:v"], {
    limits: { maxOutputBytes: 16 }
  });
  assert.notEqual(result.exitCode, 0);
  assert.match(stderr, /output/i);
  assert.equal(volume.existsSync("/out"), false);
});

for (const selector of ["", ":v:0"]) {
  it(`accepts the heartbeat option${selector || " without a selector"}`, async () => {
    const { result, stderr, volume } = await run(fixtures[0]!.inputHex, [`-fix_sub_duration_heartbeat${selector}`]);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(cues(volume), fixtures[0]!.expected[1]);
  });
}
it("only fixes subtitles from the input that enabled duration fixing", async () => {
  const { result, stderr, volume } = await run(fixtures[0]!.inputHex, ["-fix_sub_duration_heartbeat:v"], {
    extraInputs: ["-i", "/in"], maps: ["-map", "0:v", "-map", "0:s", "-map", "1:s"]
  });
  assert.equal(result.exitCode, 0, stderr);
  const tracks = parseMkv(volume.readFileSync("/out") as Buffer).tracks.filter(track => track.type === "subtitle");
  assert.equal(tracks[0]!.samples.length, 5);
  assert.equal(tracks[1]!.samples.length, 1);
});
it("unmapped video cannot supply subtitle heartbeats", async () => {
  const { result, stderr, volume } = await run(fixtures[0]!.inputHex, ["-fix_sub_duration_heartbeat:v"], {
    maps: ["-map", "0:s"]
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(cues(volume), []);
});
