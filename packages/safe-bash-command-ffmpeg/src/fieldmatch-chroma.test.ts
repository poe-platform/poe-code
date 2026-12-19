import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { Volume } from "memfs";
import { fieldmatch } from "./fieldmatch.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/fieldmatch-chroma.json" with { type: "json" };

// Recorded FFmpeg 5.1.4 WASM results. Detector arithmetic also matches 7.0.2;
// these clips use combmatch=sc, outside the newer full-comb fallback.
for (const fixture of fixtures) {
  const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
  for (const expected of fixture.results) {
    it(`matches recorded fieldmatch pixels and comb diagnostics: ${fixture.name} ${expected.option || "defaults"}`, async () => {
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "debug", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", "32x24", "-framerate", "24", "-i", "/in", "-vf",
          `fieldmatch${expected.option ? `=${expected.option}` : ""}`, "-vsync", "0",
          "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(createHash("sha256").update(volume.readFileSync("/out") as Buffer).digest("hex"), expected.sha256);
      assert.deepEqual(stderr.split("\n").filter(line => line.includes("COMBS:")).map(line => line.slice(line.indexOf("] ") + 2)), expected.logs);
    });
  }

  it(`preserves selected fields while setting chroma comb metadata: ${fixture.name}`, async () => {
    const frames = Array.from({ length: 8 }, (_, index) => {
      const data = new Uint8Array(32 * 24 * 4);
      return { width: 32, height: 24, ptsSeconds: index / 24, durationSeconds: 1 / 24, keyframe: true, data,
        native: { format: 5, colorspace: 2, fullRange: 0, width: 32, height: 24,
          pixels: input.subarray(index * 2304, (index + 1) * 2304), rgba: data } };
    });
    const baseline = await fieldmatch(frames, "", new MediaBudgetTracker());
    const chroma = await fieldmatch(frames, "chroma=1", new MediaBudgetTracker());
    assert.deepEqual(chroma.map(frame => frame.native!.pixels), baseline.map(frame => frame.native!.pixels));
    assert.deepEqual(baseline.map(frame => frame.interlaced), Array(8).fill(false));
    assert.deepEqual(chroma.map(frame => frame.interlaced), Array(8).fill(fixture.name === "noise"));
    if (fixture.name === "noise") assert.ok(chroma.every(frame => frame.topFieldFirst));
  });
}

it("reports p/c/n scores without forcing b/u and honors diagnostic severity", async () => {
  const pixels = inflateSync(Buffer.from(fixtures[1]!.inputDeflate, "base64")).subarray(0, 2304);
  const data = new Uint8Array(32 * 24 * 4);
  const frame = { width: 32, height: 24, ptsSeconds: 0, durationSeconds: 1 / 24, keyframe: true, data,
    native: { format: 5, colorspace: 2, fullRange: 0, width: 32, height: 24, pixels, rgba: data } };
  for (const logLevel of [16, 24, 32, 48]) {
    const logs: string[] = [];
    const result = await fieldmatch([frame], "combdbg=pcn:cthresh=-1:chroma=1", new MediaBudgetTracker(), undefined,
      { logLevel, async write(text) { logs.push(text); } });
    assert.equal(result[0]!.interlaced, true);
    assert.equal(logs.filter(line => line.includes("Frame #0")).length, Number(logLevel >= 24));
    assert.equal(logs.filter(line => line.startsWith("[fieldmatch] COMBS:")).length, Number(logLevel >= 32));
    assert.equal(logs.filter(line => line.includes("SC:")).length, Number(logLevel >= 48));
    for (const line of logs.filter(line => line.includes("COMBS:"))) assert.ok(line.includes("240 240 240  -1  -1"), line);
  }
  for (const option of ["chroma=2", "combdbg=3"]) {
    await assert.rejects(fieldmatch([frame], option, new MediaBudgetTracker()), /invalid/);
  }
  await assert.rejects(fieldmatch([frame], "chroma=1", new MediaBudgetTracker({ maxMemoryBytes: 3000 })), /maxMemoryBytes/);
});
