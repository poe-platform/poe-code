import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { parseWav } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { Shell } from "../src/shell/index.js";

const args = ["-hide_banner", "-nostats", "-v", "info", "-y", "-i", "/in.wav",
  "-af", "ebur128=peak=sample+true:metadata=1,ametadata=print", "-c:a", "pcm_s16le", "/out.wav"];
const samples = Float64Array.from({ length: 51200 }, (_, i) =>
  2 * Math.round((i < 25600 ? 1024 : 4096) * Math.sin(2 * Math.PI * i / 8 + Math.PI / 8)) / 32768);

test("bundled ebur128 admits and releases its memory while preserving PCM and loudness", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  for (const divisor of [1, 2]) {
    const input = samples.map(value => value / divisor);
    await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000, channels: [input] }));
    let stderr = "", live = 0, reservations = 0, releases = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) {
        assert.ok(live >= (3200 + 24000) * 8, "measurement storage remains admitted during execution");
        stderr += new TextDecoder().decode(bytes);
      } },
      memoryBudget: { reserve(bytes) {
        assert.ok(bytes > 0);
        live += bytes;
        reservations++;
        let released = false;
        return () => {
          assert.equal(released, false, "each reservation is released exactly once");
          released = true;
          live -= bytes;
          releases++;
        };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(reservations > 0);
    assert.equal(releases, reservations);
    assert.equal(live, 0);
    const output = parseWav(await readFuseFile(fs, "/out.wav")).tracks[0]!.decodedAudio!;
    assert.equal(output.sampleRate, 8000);
    assert.deepEqual(output.channelData, [Float32Array.from(input)]);
    const metadata = stderr.split("\n").filter(line => line.includes("lavfi.r128."))
      .map(line => line.slice(line.indexOf("lavfi.r128.")));
    assert.equal(metadata.length, 640);
    const final = new Map(metadata.slice(-10).map(line =>
      [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
    // Recorded FFmpeg 7.0.2 measurements for the two-level PCM fixture.
    assert.equal(final.get("lavfi.r128.I"), divisor === 1 ? "-17.787" : "-23.807");
    assert.equal(final.get("lavfi.r128.LRA"), "10.280");
    assert.equal(final.get("lavfi.r128.sample_peak"), divisor === 1 ? "0.231" : "0.115");
    assert.equal(final.get("lavfi.r128.true_peak"), divisor === 1 ? "0.251" : "0.126");
  }
});

for (const outcome of ["denied", "cancelled", "invalid filter"] as const) {
  test(`bundled ebur128 preserves output and releases reservations when ${outcome}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000, channels: [samples] }));
    await writeFuseFile(fs, "/out.wav", Buffer.from("KEEP"));
    const controller = new AbortController(), reason = new Error(`ebur128 ${outcome}`);
    let live = 0, reservations = 0, releases = 0, stderr = "";
    const execution = createFfmpegCommand().execute({
      command: "ffmpeg", args: outcome === "invalid filter"
        ? args.map(value => value.startsWith("ebur128=") ? "ebur128=unknown=1" : value) : args,
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) {
        stderr += new TextDecoder().decode(bytes);
        if (outcome === "cancelled" && stderr.includes("lavfi.r128.")) controller.abort(reason);
      } },
      memoryBudget: { reserve(bytes) {
        assert.ok(bytes > 0);
        reservations++;
        if (outcome === "denied") throw reason;
        live += bytes;
        let released = false;
        return () => {
          assert.equal(released, false);
          released = true;
          live -= bytes;
          releases++;
        };
      } }
    });
    if (outcome === "invalid filter") {
      assert.notEqual((await execution).exitCode, 0);
      assert.ok(stderr.includes("unknown"), stderr);
    } else await assert.rejects(async () => execution, error => error === reason);
    assert.ok(reservations > 0);
    assert.equal(releases, outcome === "denied" ? 0 : reservations);
    assert.equal(live, 0);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out.wav")).toString(), "KEEP");
  });
}

test("Shell rejects ebur128 under its shared memory cap and admits a later execution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ limits: { memoryBytes: 256 * 1024 * 1024 } }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000, channels: [samples] }));
  await writeFuseFile(fs, "/out.wav", Buffer.from("KEEP"));
  const script = `ffmpeg ${args.join(" ")}`;
  await assert.rejects(shell.exec(script, { limits: { maxMemoryBytes: 4096 } }), { name: "ShellLimitError" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/out.wav")).toString(), "KEEP");
  const result = await shell.exec(script, { limits: { maxMemoryBytes: 258 * 1024 * 1024 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(parseWav(await readFuseFile(fs, "/out.wav")).tracks[0]!.decodedAudio!.channelData,
    [Float32Array.from(samples)]);
});
