import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg, type FfmpegLimits } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = readFileSync(new URL("./fixtures/data-frames.mov", import.meta.url));

async function copy(options: string[], limits?: Partial<FfmpegLimits>, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "keep" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args: ["-v", "error", "-y", "-i", "/in", "-map", "0:d:0", "-c", "copy", ...options, "-f", "data", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Recorded FFmpeg 7.0.2 results: zero packets is empty; one packet and
// unlimited copy both preserve the complete MOV timecode packet 00016b97.
for (const [options, hex] of [
  [[], "00016b97"], [["-dframes", "0"], ""], [["-dframes", "1"], "00016b97"],
  [["-frames:d", "0"], ""], [["-frames:d:0", "1"], "00016b97"],
  [["-frames:0", "0"], ""], [["-dframes", "0", "-frames:d:0", "1"], "00016b97"],
  [["-frames:d:1", "0"], "00016b97"]
] as [string[], string][]) {
  it(`limits selected data packets: ${options.join(" ") || "unlimited"}`, async () => {
    const result = await copy(options);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), hex);
  });
}

for (const count of [0, 1]) {
  it(`limits synchronous data extraction to ${count} packets`, () => {
    const volume = Volume.fromJSON({ "/in": input });
    const result = evalSyncFfmpeg(["-y", "-i", "/in", "-vn", "-c", "copy", "-dframes", String(count), "-f", "mov", "/out"], undefined,
      path => volume.readFileSync(path) as Buffer,
      (path, bytes) => { volume.writeFileSync(path, bytes); return true; });
    assert.equal(result, "");
    const samples = parseMp4(volume.readFileSync("/out") as Buffer).tracks.flatMap(track => track.samples);
    assert.equal(samples.length, count);
    assert.equal(Buffer.concat(samples.map(sample => sample.data)).toString("hex"), count === 0 ? "" : "00016b97");
  });
}

for (const value of ["bad", "1.5", "-1"]) {
  it(`rejects invalid data frame limit ${value} before replacing output`, async () => {
    const result = await copy(["-dframes", value]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /frame limit/);
    assert.equal(result.output.toString(), "keep");
  });
}

for (const limits of [{ maxOutputBytes: 3 }, { maxMemoryBytes: input.length - 1 }]) {
  it(`preserves resource limits with data frame limits: ${JSON.stringify(limits)}`, async () => {
    const result = await copy(["-dframes", "1"], limits);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /Resource limit exceeded/);
    assert.equal(result.output.toString(), "keep");
  });
}

it("preserves cancellation during data extraction", async () => {
  await assert.rejects(copy(["-dframes", "1"], undefined, AbortSignal.abort()), { name: "AbortError" });
});

it("preserves CPU limits during data extraction", async () => {
  await assert.rejects(copy(["-dframes", "1"], { maxCpuMs: -1 }), /maxCpuMs/);
});
