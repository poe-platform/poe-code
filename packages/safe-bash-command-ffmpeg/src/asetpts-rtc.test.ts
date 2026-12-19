import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createAudioTimestampTransform } from "./audio-clock.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

it("asetpts clocks use Unix microseconds, refresh per frame, and retain each filter's start", (t) => {
  let now = 1_800_000_000_123;
  t.mock.method(Date, "now", () => now);
  const start = createAudioTimestampTransform("RTCSTART", 8000, 1 / 8000);
  const current = createAudioTimestampTransform("RTCTIME", 8000, 1 / 8000);
  const elapsed = createAudioTimestampTransform("RTCTIME-RTCSTART", 8000, 1 / 8000);
  const frame = { start: 0, end: 8, pts: 16 };
  assert.equal(start(frame), 1_800_000_000_123_000);
  assert.equal(current(frame), 1_800_000_000_123_000);
  assert.equal(elapsed(frame), 0);
  now += 7;
  const laterStart = createAudioTimestampTransform("RTCSTART", 8000, 1 / 8000);
  assert.equal(start({ ...frame, start: 8, end: 16, pts: 24 }), 1_800_000_000_123_000);
  assert.equal(current(frame), 1_800_000_000_130_000);
  assert.equal(elapsed(frame), 7000);
  assert.equal(laterStart(frame), 1_800_000_000_130_000);
  now -= 10;
  assert.equal(current(frame), 1_800_000_000_120_000);
  assert.equal(elapsed(frame), -3000);
  assert.equal(start(frame), 1_800_000_000_123_000);
});

for (const complex of [false, true]) {
  for (const variable of ["RTCTIME", "RTCSTART"]) {
    it(`asetpts accepts ${variable} and preserves PCM (${complex ? "complex" : "simple"})`, async () => {
      const input = Buffer.alloc(160);
      for (let i = 0; i < 80; i++) input.writeInt16LE(100 + 17 * i, i * 2);
      const volume = Volume.fromJSON({ "/in": input });
      const filter = `asetnsamples=n=8:p=0,asetpts=PTS+16,asetpts='gte(${variable},0)',aselect='eq(pts,1)'`;
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg",
        args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
          ...(complex ? ["-filter_complex", `[0:a]${filter}[s]`, "-map", "[s]"] : ["-af", filter]),
          "-f", "s16le", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), input);
    });
  }
}
