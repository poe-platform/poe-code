import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { mp3Ast, parseWav, serializeWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const recordings = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/mp3-quality-stream-index.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: { "in.wav": [string] } };
  control: string[];
  reference: { samples: number };
}[];

async function convert(args: string[], input: Uint8Array, sync = false, maxMemoryBytes?: number) {
  const volume = Volume.fromJSON({});
  volume.writeFileSync("/in.wav", input);
  if (sync) {
    assert.equal(evalSyncFfmpeg(args, undefined,
      path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
      (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), undefined);
    assert.deepEqual(volume.readdirSync("/"), ["in.wav"], "sync fallback must not write output");
  }
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(maxMemoryBytes === undefined ? {} : { limits: { maxMemoryBytes } }), {
    args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { volume, exitCode: result.exitCode, stderr };
}

for (const recording of recordings) {
  it(`matches audio quality for absolute output stream zero: ${recording.case.name}`, async () => {
    const input = Buffer.from(recording.case.files["in.wav"][0], "hex");
    const control = await convert(recording.control, input);
    assert.equal(control.exitCode, 0, control.stderr);
    const result = await convert(recording.case.args, input);
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = result.volume.readFileSync("/out.mp3") as Buffer;
    assert.deepEqual(bytes, control.volume.readFileSync("/out.mp3"));
    const expected = parseWav(input).tracks[0]!.decodedAudio!;
    const audio = parseWav(serializeWav(mp3Ast().parse(bytes))).tracks[0]!.decodedAudio!;
    assert.equal(audio.sampleRate, expected.sampleRate);
    assert.equal(audio.channels, expected.channels);
    for (const channel of audio.channelData) assert.equal(channel.length, recording.reference.samples);
  });
}

const input = Buffer.from(recordings[0]!.case.files["in.wav"][0], "hex");
const prefix = ["-v", "error", "-i", "/in.wav", "-c:a", "libmp3lame"];

it("falls back for stream quality and resets quality between output files", async () => {
  const control = await convert([...prefix, "-q:a", "2.5", "/out.mp3"], input);
  const defaults = await convert([...prefix, "/out.mp3"], input);
  const result = await convert([...prefix, "-q:0", "2.5", "/first.mp3", "/second.mp3"], input, true);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.volume.readFileSync("/first.mp3"), control.volume.readFileSync("/out.mp3"));
  assert.deepEqual(result.volume.readFileSync("/second.mp3"), defaults.volume.readFileSync("/out.mp3"));
});

it("uses the last matching quality option and ignores unmatched output streams", async () => {
  const control = await convert([...prefix, "-q:a", "2.5", "/out.mp3"], input);
  for (const options of [["-q:a", "9", "-q:0", "2.5"], ["-q:0", "9", "-q:a", "2.5"], ["-q:0", "2.5", "-q:1", "9"], ["-qscale:0", "2.5"]]) {
    const result = await convert([...prefix, ...options, "/out.mp3"], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.volume.readFileSync("/out.mp3"), control.volume.readFileSync("/out.mp3"));
  }
});

it("selects the mapped output stream independently of its input index", async () => {
  const control = await convert([...prefix, "-q:a", "2.5", "/out.mp3"], input);
  const result = await convert(["-v", "error", "-i", "/in.wav", "-i", "/in.wav", "-map", "1:0", "-q:0", "2.5", "/out.mp3"], input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.volume.readFileSync("/out.mp3"), control.volume.readFileSync("/out.mp3"));
});

it("rejects malformed quality stream selectors", async () => {
  for (const selector of ["", "-1", "0x0", "0:1", "a:garbage"]) {
    const result = await convert([...prefix, `-q:${selector}`, "2.5", "/out.mp3"], input);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /Invalid stream specifier/);
    assert.equal(result.volume.existsSync("/out.mp3"), false);
  }
});

it("rejects invalid absolute stream quality without output", async () => {
  for (const value of ["", "garbage", "2junk", "NaN", "Infinity", undefined]) {
    const result = await convert([...prefix, "-q:0", ...(value === undefined ? [] : [value, "/out.mp3"])], input, true);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /Invalid audio quality/);
    assert.equal(result.volume.existsSync("/out.mp3"), false);
  }
});

it("keeps absolute stream quality within the command memory limit", async () => {
  const result = await convert([...prefix, "-q:0", "2.5", "/out.mp3"], input, false, 1);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /maxMemoryBytes/);
  assert.equal(result.volume.existsSync("/out.mp3"), false);
});
