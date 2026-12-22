import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMkv, serializeMkv, wavAst } from "@poe-code/mp4-ast";
import { encodeWav } from "@poe-code/audio-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const subtitles = parseMkv(readFileSync(new URL("./fixtures/embedded-subtitles/tracks.mkv", import.meta.url)));
const audio = wavAst().parse(encodeWav({ sampleRate: 8000, channels: [new Float64Array([0.25, -0.25])] })).tracks[0]!;
const input = Buffer.from(serializeMkv({ ...subtitles, tracks: [
  subtitles.tracks[0]!, { ...audio, id: 3 }, subtitles.tracks[1]!
] }));
const source = parseMkv(input);

async function run(options: string[], maps = ["-map", "0"], limits = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in.mkv": input, "/out.mkv": "unchanged" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args: ["-v", "error", "-y", ...options, ...maps, "-c", "copy", "/out.mkv"],
    cwd: "/", env: {}, signal, stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr, volume };
}

// Native FFmpeg removes discarded input streams even with explicit -map 0 -c copy.
for (const [options, indexes] of [
  [[], [0, 1, 2]],
  [["-discard:s", "all"], [1]],
  [["-discard:s:0", "all"], [1, 2]],
  [["-discard:2", "48"], [0, 1]],
  [["-discard", "all", "-discard:a", "none"], [1]],
  [["-discard:s", "all", "-discard:s:1", "default"], [1, 2]],
  [["-discard:s", "all", "-discard:s", "-16"], [0, 1, 2]],
] as [string[], number[]][]) {
  it(`selects input streams with ${options.join(" ") || "no discard"}`, async () => {
    const result = await run([...options, "-i", "/in.mkv"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const tracks = parseMkv(result.volume.readFileSync("/out.mkv") as Buffer).tracks;
    assert.deepEqual(tracks.map(track => track.type), indexes.map(index => source.tracks[index]!.type));
    assert.deepEqual(tracks.map(track => track.samples.map(sample => sample.data)),
      indexes.map(index => source.tracks[index]!.samples.map(sample => sample.data)));
  });
}

it("preserves original numeric map indexes after discarding subtitles", async () => {
  const result = await run(["-discard:s", "all", "-i", "/in.mkv"], ["-map", "0:1"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(parseMkv(result.volume.readFileSync("/out.mkv") as Buffer).tracks.map(track => track.type), ["audio"]);
});

it("resets discard selection at the next input", async () => {
  const result = await run(["-discard:s", "all", "-i", "/in.mkv", "-i", "/in.mkv"], ["-map", "0", "-map", "1"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(parseMkv(result.volume.readFileSync("/out.mkv") as Buffer).tracks.map(track => track.type),
    ["audio", "subtitle", "audio", "subtitle"]);
});

for (const maps of [[], ["-map", "0:s?", "-map", "0:a"]]) {
  it(`omits discarded streams from ${maps.length ? "optional maps" : "automatic selection"}`, async () => {
    const result = await run(["-discard:s", "all", "-i", "/in.mkv"], maps);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(parseMkv(result.volume.readFileSync("/out.mkv") as Buffer).tracks.map(track => track.type), ["audio"]);
  });
}

it("honors input discard in the synchronous evaluator", () => {
  let output: Uint8Array | undefined;
  assert.equal(evalSyncFfmpeg(["-discard:s", "all", "-i", "/in.mkv", "-c", "copy", "/out.mkv"], undefined,
    path => path === "/in.mkv" ? input : undefined, (_path, bytes) => { output = bytes; return true; }), "");
  assert.deepEqual(parseMkv(output!).tracks.map(track => track.type), ["audio"]);
});

for (const [options, maps] of [
  [["-discard:s", "all", "-i", "/in.mkv"], ["-map", "0:s"]],
  [["-discard:s", "invalid", "-i", "/in.mkv"], []],
  [["-discard:s:nope", "all", "-i", "/in.mkv"], []],
  [["-i", "/in.mkv", "-discard:s", "all"], []],
] as [string[], string[]][]) {
  it(`rejects ${[...options, ...maps].join(" ")} without changing output`, async () => {
    const result = await run(options, maps);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.volume.readFileSync("/out.mkv", "utf8"), "unchanged");
  });
}

for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxMemoryBytes: 1 }]) {
  it(`retains limits with discard: ${JSON.stringify(limits)}`, async () => {
    const result = await run(["-discard:s", "all", "-i", "/in.mkv"], undefined, limits);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.volume.readFileSync("/out.mkv", "utf8"), "unchanged");
  });
}

it("retains cancellation with input discard", async () => {
  await assert.rejects(run(["-discard:s", "all", "-i", "/in.mkv"], undefined, {},
    AbortSignal.abort(new Error("cancelled"))), /cancelled/);
});
