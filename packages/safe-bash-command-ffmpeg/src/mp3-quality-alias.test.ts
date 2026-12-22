import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { mp3Ast, parseWav, serializeWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 records identical MP3 bytes for -aq and -q:a at quality 2.5.
// Compare this encoder's own outputs, retaining the recorded audio dimensions.
const recordings: {
  case: { name: string; args: string[]; files: { "in.wav": [string, string] } };
  control: string[];
  reference: { samples: number };
}[] = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/audio-quality-alias.json.gz", import.meta.url))).toString());

for (const recording of recordings) {
  it(`encodes identical MP3 bytes with the legacy quality alias: ${recording.case.name}`, async () => {
    const input = Buffer.from(recording.case.files["in.wav"][0], "hex");
    const source = parseWav(input).tracks[0]!.decodedAudio!;
    const outputs = [];
    for (const args of [recording.control, recording.case.args]) {
      const volume = Volume.fromJSON({ "/in.wav": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      outputs.push(volume.readFileSync("/out.mp3") as Buffer);
      assert.deepEqual(volume.readFileSync("/in.wav"), input);
    }
    assert.deepEqual(outputs[1], outputs[0]);
    const audio = parseWav(serializeWav(mp3Ast().parse(outputs[1]!))).tracks[0]!.decodedAudio!;
    assert.equal(audio.sampleRate, source.sampleRate);
    assert.equal(audio.channels, source.channels);
    for (const channel of audio.channelData) assert.equal(channel.length, recording.reference.samples);
  });
}
