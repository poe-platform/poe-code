import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { parseMkv } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: 8000/2000 mono samples at 8 kHz, mapped to PCM16 Matroska.
// -shortest admits 1536/2000 samples; the longer stream's fourth packet is dropped.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/shortest-audio.json.gz", import.meta.url))).toString()) as {
  inputHex: string; files: Record<string, string>; cases: { name: string; args: string[]; hex: string }[];
};

for (const recording of fixture.cases) {
  for (const reverse of [false, true]) {
    it(`retains native audio packets with ${recording.name}, reversed maps=${reverse}`, async () => {
      const volume = Volume.fromJSON(Object.fromEntries(Object.entries({ "/in": fixture.inputHex, ...fixture.files })
        .map(([path, hex]) => [path, Buffer.from(hex, "hex")])));
      const args = recording.args.map(arg => reverse && arg === "0:a" ? "1:a" : reverse && arg === "1:a" ? "0:a" : arg);
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: {
        maxCpuMs: 2000, maxMemoryBytes: 4 * 1024 * 1024, maxOutputBytes: 1024 * 1024
      } }), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const actual = parseMkv(volume.readFileSync("/out") as Buffer);
      const expected = parseMkv(Buffer.from(recording.hex, "hex"));
      const expectedTracks = reverse ? [...expected.tracks].reverse() : expected.tracks;
      assert.equal(actual.tracks.length, 2);
      for (const [index, track] of actual.tracks.entries()) {
        const reference = expectedTracks[index]!;
        assert.equal(track.samples.length, reference.samples.length);
        assert.deepEqual(track.samples.map(({ pts, duration, data }) => [pts / track.timescale, duration / track.timescale, data]),
          reference.samples.map(({ pts, duration, data }) => [pts / reference.timescale, duration / reference.timescale, data]));
      }
    });
  }
}

for (const limit of ["maxCpuMs", "maxMemoryBytes", "maxOutputBytes"] as const) {
  it(`honors ${limit} without replacing the destination`, async () => {
    const volume = Volume.fromJSON({ "/out": "keep", ...Object.fromEntries(
      Object.entries({ "/in": fixture.inputHex, ...fixture.files }).map(([path, hex]) => [path, Buffer.from(hex, "hex")])) });
    let stderr = "";
    const execution = executeWithVolume(createFfmpegCommand({ limits: { [limit]: limit === "maxCpuMs" ? -1 : 1 } }), {
      args: fixture.cases[1]!.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    if (limit === "maxCpuMs") await assert.rejects(execution, { limitName: limit });
    else {
      assert.notEqual((await execution).exitCode, 0);
      assert.ok(stderr.includes(limit), stderr);
    }
    assert.equal(volume.readFileSync("/out", "utf8"), "keep");
  });
}

it("honors cancellation without replacing the destination", async () => {
  const volume = Volume.fromJSON({ "/out": "keep" });
  const reason = new Error("stop shortest audio");
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    args: fixture.cases[1]!.args, cwd: "/", env: {}, signal: AbortSignal.abort(reason),
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  } as never, volume), error => error === reason);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
});
