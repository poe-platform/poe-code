import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseWav } from "@poe-code/mp4-ast";
import { encodeWav } from "@poe-code/audio-ast";
import { createFfmpegCommand, evalSyncFfmpeg, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const wav = encodeWav({ sampleRate: 8000, channels: [Float64Array.from([0, 1, -1, 2, -2, 3, -3, 4], value => value / 32768)] });

async function run(args: string[], sync = false, options: FfmpegCommandsOptions = {}) {
  const volume = Volume.fromJSON({ "/-version": Buffer.from(wav), "/-dispositions": Buffer.from(wav), "/--help": Buffer.from(wav), "/out.wav": "KEEP", "/-frames": Buffer.from([0]) });
  const reads: string[] = [];
  const writes: string[] = [];
  let stdout = "";
  let stderr = "";
  let syncResult: string | undefined;
  if (sync) {
    syncResult = evalSyncFfmpeg(args, undefined,
      path => { reads.push(path); return volume.readFileSync(`/${path}`) as Buffer; },
      (path, bytes) => { writes.push(path); volume.writeFileSync(`/${path}`, bytes); return true; });
    if (syncResult !== undefined) return { exitCode: 0, stdout: syncResult, stderr, reads, writes, volume, syncResult };
  }
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, memory => observeFiles(memory, {
    read(path, bytes) { reads.push(path); return bytes; },
    create(path) { writes.push(path); }
  }));
  return { ...result, stdout, stderr, reads, writes, volume, syncResult };
}

for (const sync of [false, true]) {
  it(`lists no lavfi sinks (${sync ? "sync" : "async"})`, async () => {
    // Recorded FFmpeg 7.0.2 result: lavfi is input-only.
    const result = await run(["-hide_banner", "-sinks", "lavfi"], sync, {
      limits: { maxOutputBytes: 0, maxMemoryBytes: 1, maxCpuMs: 2000 }
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    if (sync) assert.equal(result.syncResult, "");
    assert.deepEqual(result.reads, []);
    assert.deepEqual(result.writes, []);
    assert.equal(result.volume.readFileSync("/out.wav", "utf8"), "KEEP");
  });

  for (const args of [["-sinks"], ["-sinks", "unsupported-device"]]) {
    it(`rejects unsupported sink requests (${sync ? "fallback" : "async"}, ${args.join(" ")})`, async () => {
      const result = await run(args, sync);
      assert.notEqual(result.exitCode, 0);
      assert.equal(result.stdout, "");
      assert.equal(result.syncResult, undefined);
      assert.deepEqual(result.reads, []);
      assert.deepEqual(result.writes, []);
    });
  }

  it(`lists portable bitstream filters without input (${sync ? "sync" : "async"})`, async () => {
    const result = await run(["-hide_banner", "-bsfs"], sync);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.startsWith("Bitstream filters:\n"));
    assert.ok(result.stdout.includes("\naac_adtstoasc\n"));
    assert.ok(result.stdout.includes("\nfilter_units\n"));
    assert.equal(result.stderr, "");
    if (sync) assert.equal(result.syncResult, result.stdout);
    assert.deepEqual(result.reads, []);
    assert.deepEqual(result.writes, []);
  });

  it(`reports the portable license without input (${sync ? "sync" : "async"})`, async () => {
    const result = await run(["-hide_banner", "-L"], sync);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.startsWith("safe-bash-command-ffmpeg (portable ffmpeg implementation)\n"));
    assert.ok(result.stdout.includes("MIT License"));
    assert.ok(result.stdout.includes("Third-party components retain their own licenses"));
    assert.equal(result.stderr, "");
    if (sync) assert.equal(result.syncResult, result.stdout);
    assert.deepEqual(result.reads, []);
    assert.deepEqual(result.writes, []);
  });

  for (const filename of ["-version", "--help", "-dispositions"]) {
    it(`converts the literal ${filename} WAV (${sync ? "sync" : "async"})`, async () => {
      const result = await run(["-y", "-i", filename, "-c:a", "copy", "out.wav"], sync);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      if (sync) assert.equal(result.syncResult, "");
      assert.ok(result.reads.some(path => path.endsWith(filename)));
      assert.ok(result.writes.some(path => path.endsWith("out.wav")));
      assert.deepEqual(parseWav(result.volume.readFileSync("/out.wav") as Buffer).tracks[0]!.decodedAudio, parseWav(wav).tracks[0]!.decodedAudio);
    });
  }

  it(`lists dispositions without media (${sync ? "sync" : "async"})`, async () => {
    const result = await run(["-hide_banner", "-dispositions"], sync);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, [
      "default", "dub", "original", "comment", "lyrics", "karaoke", "forced",
      "hearing_impaired", "visual_impaired", "clean_effects", "attached_pic", "timed_thumbnails",
      "non_diegetic", "captions", "descriptions", "metadata", "dependent", "still_image", "multilayer", ""
    ].join("\n"));
    assert.equal(result.stderr, "");
    if (sync) assert.equal(result.syncResult, result.stdout);
    assert.deepEqual(result.reads, []);
    assert.deepEqual(result.writes, []);
  });

  for (const flag of ["-version", "-h", "-formats", "-filters"]) {
    it(`retains standalone ${flag} (${sync ? "sync" : "async"})`, async () => {
      const result = await run([flag], sync);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stdout.length > 0);
      assert.deepEqual(result.reads, []);
      assert.deepEqual(result.writes, []);
    });
  }

  for (const args of [["-madeup", "-version"], ["-i", "--help", "-madeup", "-version", "out.wav"]]) {
    it(`rejects an unknown option before version (${sync ? "fallback" : "async"}, ${args.join(" ")})`, async () => {
      const result = await run(args, sync);
      assert.equal(result.exitCode, 8);
      assert.ok(result.stderr.includes("Unrecognized option 'madeup'"), result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.syncResult, undefined);
      assert.deepEqual(result.reads, []);
      assert.deepEqual(result.writes, []);
      assert.equal(result.volume.readFileSync("/out.wav", "utf8"), "KEEP");
    });
  }
}

it("limits license output before publication", async () => {
  const result = await run(["-hide_banner", "-L"], false, { limits: { maxOutputBytes: 1 } });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("maxOutputBytes"), result.stderr);
  assert.equal(result.stdout, "");
  assert.deepEqual(result.reads, []);
  assert.deepEqual(result.writes, []);
});

it("limits bitstream catalog output before publication", async () => {
  const result = await run(["-bsfs"], false, { limits: { maxOutputBytes: 1 } });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("maxOutputBytes"), result.stderr);
  assert.equal(result.stdout, "");
  assert.deepEqual(result.reads, []);
  assert.deepEqual(result.writes, []);
});

for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxMemoryBytes: 1 }]) {
  it(`retains ${Object.keys(limits)[0]} for a flag-named input`, async () => {
    const result = await run(["-y", "-i", "-version", "-af", "volume=1", "out.wav"], false, { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("maxInputBytes" in limits ? "EFBIG" : Object.keys(limits)[0]!), result.stderr);
    assert.equal(result.stdout, "");
    assert.deepEqual(result.writes, []);
    assert.equal(result.volume.readFileSync("/out.wav", "utf8"), "KEEP");
  });
}

for (const limits of [{ maxFrames: 0 }, { maxSamplesPerTrack: 0 }]) {
  it(`retains ${Object.keys(limits)[0]} for a flag-named raw video input`, async () => {
    const result = await run(["-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "1x1", "-i", "-frames", "-f", "rawvideo", "out.wav"], false, { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!), result.stderr);
    assert.deepEqual(result.writes, []);
    assert.equal(result.volume.readFileSync("/out.wav", "utf8"), "KEEP");
  });
}

it("honors cancellation before reading a flag-named input", async () => {
  const reason = new Error("cancel introspection input");
  const volume = Volume.fromJSON({ "/--help": Buffer.from(wav), "/out.wav": "KEEP" });
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-y", "-i", "--help", "out.wav"], cwd: "/", env: {}, signal: AbortSignal.abort(reason),
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume, memory => observeFiles(memory, {
    read() { assert.fail("unexpected input read"); },
    create() { assert.fail("unexpected output mutation"); }
  })), error => error === reason);
  assert.equal(volume.readFileSync("/out.wav", "utf8"), "KEEP");
});

it("checks disposition output limits before publishing", async () => {
  const report = await run(["-dispositions"]);
  assert.equal(report.exitCode, 0, report.stderr);
  const maxOutputBytes = new TextEncoder().encode(report.stdout).length;
  const exact = await run(["-dispositions"], false, { limits: { maxOutputBytes } });
  assert.equal(exact.exitCode, 0, exact.stderr);
  assert.equal(exact.stdout, report.stdout);
  const limited = await run(["-dispositions"], false, { limits: { maxOutputBytes: maxOutputBytes - 1 } });
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, "");
  assert.ok(limited.stderr.includes("Resource limit exceeded for maxOutputBytes"), limited.stderr);
  assert.deepEqual(limited.reads, []);
  assert.deepEqual(limited.writes, []);
});
