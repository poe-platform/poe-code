import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { parseMkv } from "@poe-code/mp4-ast";
import { adler32 } from "safe-bash-checksum-engine/adler32";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// Exact PCM Matroska inputs and decoded framecrc tuples recorded with FFmpeg 7.0.2.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/input-sync-matroska.json.gz", import.meta.url))).toString()) as {
  inputHex: string; files: Record<string, string>; cases: { args: string[]; packets: number[][] }[];
};
const limits = { maxCpuMs: 1000, maxMemoryBytes: 4 * 1024 * 1024, maxInputBytes: 65536,
  maxOutputBytes: 65536, maxSamplesPerTrack: 16384, maxDurationSeconds: 2 };

async function run(args: string[], overrides = {}, signal = new AbortController().signal) {
  const files = new Map<string, Uint8Array>([["/in", Buffer.from(fixture.inputHex, "hex")],
    ...Object.entries(fixture.files).map(([path, hex]): [string, Uint8Array] => [path, Buffer.from(hex, "hex")])]);
  let stderr = "";
  const result = await executeWithFiles(createFfmpegCommand({ limits: { ...limits, ...overrides } }), {
    args, command: "ffmpeg", cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  return { ...result, files, stderr };
}

for (const item of fixture.cases) {
  for (const mode of ["transcode", "uncut", "copy", "copyts"] as const) {
    const args = [...item.args];
    if (mode === "uncut") args.splice(args.indexOf("-t"), 2);
    if (mode === "copy") args[args.indexOf("-c:a") + 1] = "copy";
    if (mode === "copyts") args.unshift("-copyts", "-start_at_zero");
    it(`preserves native PCM packet timestamps and checksums with -isync ${item.args[6]} (${mode})`, async () => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      const doc = parseMkv(result.files.get("/out")!);
      assert.equal(doc.tracks.length, 2);
      for (const [index, track] of doc.tracks.entries()) {
        assert.equal(track.codecDescriptions[0]!.codecName, "pcm_s16le");
        assert.equal(track.codecDescriptions[0]!.sampleRate, 8000);
        assert.deepEqual(track.samples.map(sample => [index, Math.round(sample.dts * 8000 / track.timescale),
          Math.round(sample.pts * 8000 / track.timescale), sample.data.length / 2, sample.data.length, adler32(sample.data, 0)]),
        item.packets.filter(packet => packet[0] === index));
      }
      assert.deepEqual(Buffer.from(result.files.get("/in")!), Buffer.from(fixture.inputHex, "hex"));
      assert.deepEqual(Buffer.from(result.files.get("/in1")!), Buffer.from(fixture.files["/in1"]!, "hex"));
    });
  }
}

it("bounds input synchronization memory and output without publishing partial files", async () => {
  for (const overrides of [{ maxMemoryBytes: 1 }, { maxOutputBytes: 1 }]) {
    const result = await run(fixture.cases[1]!.args, overrides);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(Object.keys(overrides)[0]!), result.stderr);
    assert.equal(result.files.has("/out"), false);
  }
});

it("retains CPU limits and cancellation for synchronized inputs", async () => {
  await assert.rejects(run(fixture.cases[1]!.args, { maxCpuMs: -1 }), { limitName: "maxCpuMs" });
  const reason = new Error("cancel input synchronization");
  await assert.rejects(run(fixture.cases[1]!.args, {}, AbortSignal.abort(reason)), error => error === reason);
});
