import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { parseAudio } from "@poe-code/audio-ast";
import { mp3Ast } from "@poe-code/mp4-ast";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const recording = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/mp3-encoder.json.gz", import.meta.url))).toString()) as {
  inputHex: string;
  cases: { args: string[]; fields: { TSSE?: string; TIT2?: string } }[];
};
const input = Buffer.from(recording.inputHex, "hex");

for (const sync of [false, true]) {
  it(`applies the MP3 muxer encoder policy (${sync ? "sync" : "async"})`, async () => {
    let packets: Uint8Array[] | undefined;
    for (const { args, fields } of recording.cases) {
      const volume = Volume.fromJSON({ "/in.wav": input });
      if (sync) {
        // Quality selection uses the asynchronous encoder; the sync path uses its default.
        const syncArgs = args.filter((arg, index) => arg !== "-q:a" && args[index - 1] !== "-q:a");
        assert.equal(evalSyncFfmpeg(syncArgs, undefined,
          path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
      }
      const output = volume.readFileSync("/out.mp3") as Buffer;
      const tags = parseAudio(output).tags;
      // Native TSSE is build-specific; use this package's portable muxer identity.
      assert.equal(tags.encoder, fields.TSSE ? "Lavf61.7.100" : undefined, args.join(" "));
      assert.equal(tags.title, fields.TIT2, args.join(" "));
      const actualPackets = mp3Ast().parse(output).tracks[0]!.samples.map(sample => sample.data);
      packets ??= actualPackets;
      assert.ok(actualPackets.length > 0);
      assert.deepEqual(actualPackets, packets, "metadata must not change encoded audio packets");
    }
  });
}

it("includes the MP3 encoder tag in output limits and publishes no over-budget output", async () => {
  let untaggedSize = 0;
  for (const mode of ["bitexact", "output-limit", "memory-limit"] as const) {
    const volume = Volume.fromJSON({ "/in.wav": input });
    let stderr = "";
    const command = createFfmpegCommand({ limits: mode === "output-limit"
      ? { maxOutputBytes: untaggedSize } : mode === "memory-limit" ? { maxMemoryBytes: 1 } : {} });
    const result = await executeWithVolume(command, {
      command: "ffmpeg", args: ["-v", "error", "-i", "/in.wav", "-q:a", "2.5",
        ...(mode === "bitexact" ? ["-bitexact"] : []), "/out.mp3"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (mode === "bitexact") {
      assert.equal(result.exitCode, 0, stderr);
      untaggedSize = (volume.readFileSync("/out.mp3") as Buffer).length;
    } else {
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes(mode === "output-limit" ? "maxOutputBytes" : "maxMemoryBytes"), stderr);
      assert.equal(volume.existsSync("/out.mp3"), false);
    }
  }
});

it("checks the muxer tag budget before encoding its additional bytes", async t => {
  const encode = TextEncoder.prototype.encode;
  let encodedMuxer = false;
  t.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, text?: string) {
    if (text === "Lavf61.7.100") encodedMuxer = true;
    return encode.call(this, text);
  });
  const volume = Volume.fromJSON({ "/in.wav": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes: 32 } }), {
    command: "ffmpeg", args: ["-v", "error", "-i", "/in.wav", "/out.mp3"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
  assert.equal(encodedMuxer, false);
  assert.equal(volume.existsSync("/out.mp3"), false);
});
