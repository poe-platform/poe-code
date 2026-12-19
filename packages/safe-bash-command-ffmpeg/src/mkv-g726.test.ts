import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { parseMkv } from "@poe-code/mp4-ast";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

it("writes the recorded Matroska G.726 payload through async and sync FFmpeg", async () => {
  const input = Buffer.alloc(2050);
  for (let i = 0; i < 1025; i++) input.writeInt16LE((733 * i) % 16384 - 8192, i * 2);
  const volume = Volume.fromJSON({ "/in": input });
  const args = ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
    "-c:a", "g726", "-b:a", "32000", "-f", "matroska", "/out.mkv"];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out.mkv") as Buffer;
  assert.ok(output.includes(Buffer.from("A_MS/ACM")));
  const doc = parseMkv(output, { decodeAudio: false });
  const track = doc.tracks[0]!;
  assert.equal(track.codecDescriptions[0]!.codecName, "adpcm_g726");
  assert.equal(Buffer.from(track.codecDescriptions[0]!.extraData!).toString("hex"), "45000100401f0000a00f0000010004000000");
  assert.equal(doc.durationSeconds, 0.128);
  const payload = Buffer.concat(track.samples.map(sample => sample.data));
  assert.equal(payload.length, 513);
  assert.equal(payload.at(-1), 0x20);
  // Recorded FFmpeg 5.1.4 reference; no native process is needed in tests.
  assert.equal(createHash("sha256").update(payload).digest("hex"),
    "ae30f5f72707cae442c46b58e3b68455577f84d786e5329730e1d61a2e2ad37a");
  volume.unlinkSync("/out.mkv");
  assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
    (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
  assert.deepEqual(volume.readFileSync("/out.mkv"), output);
});
