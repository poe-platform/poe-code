import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { MediaBudgetTracker, parseMp4 } from "@poe-code/mp4-ast";
import { serializeFrameChecksum } from "./frame-checksum.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: 16 H.264 packets at 5 fps, keyframes at packets 0 and 8.
// Record packet clocks and payload checksums independently of SAR/flag formatting.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/copy-seek-checksum.json.gz", import.meta.url))).toString()) as {
  inputHex: string; cases: { name: string; args: string[]; packets: number[][] }[];
};

async function run(args: string[], limits = {}, signal = new AbortController().signal) {
  const files = new Map<string, Uint8Array>([["/in", Buffer.from(fixture.inputHex, "hex")]]);
  let stderr = "";
  const result = await executeWithFiles(createFfmpegCommand({ limits: {
    maxCpuMs: 1000, maxMemoryBytes: 8 * 1024 * 1024, ...limits
  } }), {
    args, command: "ffmpeg", cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  return { ...result, files, stderr };
}

for (const { name, args, packets } of fixture.cases) {
  it(`rebases copied H.264 checksum timestamps for ${name}`, async () => {
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = new TextDecoder().decode(result.files.get("/out")!);
    assert.ok(output.includes("#tb 0: 1/10240\n"), output);
    assert.deepEqual(output.split("\n").filter(line => line && !line.startsWith("#"))
      .map(line => line.split(",").slice(0, 6).map(Number)), packets);
    assert.deepEqual(Buffer.from(result.files.get("/in")!), Buffer.from(fixture.inputHex, "hex"));
  });
}

it("preserves copied packet gaps and composition offsets in all checksum formats", async () => {
  const doc = parseMp4(Buffer.from(fixture.inputHex, "hex"));
  const track = doc.tracks[0]!;
  // Retain noncontiguous packets and a PTS/DTS difference across a seek origin.
  const samples = [track.samples[0]!, track.samples[3]!, track.samples[8]!]
    .map(sample => ({ ...sample, pts: sample.pts + 1024, cts: 1024 }));
  const edited = { ...doc, tracks: [{ ...track, samples, editList: [{
    mediaTime: 6144, segmentDuration: 2600, mediaRateInteger: 1, mediaRateFraction: 0
  }] }] };
  for (const format of ["framecrc", "framemd5", "framehash"]) {
    const output = new TextDecoder().decode(await serializeFrameChecksum(edited, format,
      format === "framemd5" ? "md5" : "sha256", undefined, undefined, new MediaBudgetTracker(), 2, "copy"));
    assert.deepEqual(output.split("\n").filter(line => line && !line.startsWith("#"))
      .map(line => line.split(",").slice(0, 5).map(Number)), [
      [0, -6144, -5120, 2048, 851], [0, 0, 1024, 2048, 250], [0, 10240, 11264, 2048, 384]
    ]);
  }
});

it("retains memory and CPU limits and cancellation for copied checksum seeks", async () => {
  const args = fixture.cases[3]!.args;
  const result = await run(args, { maxMemoryBytes: 1 });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("maxMemoryBytes"), result.stderr);
  assert.equal(result.files.has("/out"), false);
  await assert.rejects(run(args, { maxCpuMs: -1 }), { limitName: "maxCpuMs" });
  const reason = new Error("cancel copied checksum seek");
  await assert.rejects(run(args, {}, AbortSignal.abort(reason)), error => error === reason);
});
