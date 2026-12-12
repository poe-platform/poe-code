import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

function chunks(bytes: Buffer): Map<string, Buffer> {
  const result = new Map<string, Buffer>();
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4);
    result.set(bytes.toString("ascii", offset, offset + 4), bytes.subarray(offset + 8, offset + 8 + size));
    offset += 8 + size + (size % 2);
  }
  return result;
}

// FFmpeg n9.0.2-39-g7adfbe40dc-20261031: format, encoded data, and decoded PCM.
const recordings = [
  [1, 1, "20000100401f0000803e0000000404000000", "813fffc2e06d760589e429cf2d4ab183d06d905de1dea44c80ad54b49f13f6fb", 4096, "540f0a2da54eb2139dbc50879092360c2ad57d80db461e4274a0d3c1577af778"],
  [1, 160, "20000100401f0000803e0000000404000000", "5a8cd89cdebd837061d7b1e8a415b535c7b75c2a9bb932382a8583e1bb27d274", 4096, "5000ef5bdd7a2e14702812045a7a2344768f2212bd5537e2c1bce21fdb31ee60"],
  [1, 2048, "20000100401f0000803e0000000404000000", "564b78220a1951dceffbda91fb56e568ed51acc655299d55c15b0824d864e9df", 4096, "8e1f756b25392b172fe8c409feecade5a3409d7b1ca9509aeaa1a40a15944f23"],
  [1, 4097, "20000100401f0000803e0000000404000000", "be380f687875a86b6acebce81378230dd6f3bf30a17cf1f691e7e17447d476d4", 12288, "b101d4c864835812cec24f24b47728248af92efe56bfb61af2e0aaaedea51b4e"],
  [2, 1, "20000200401f0000803e0000000404000000", "4281d7e086226907eba6e912d6cfc1172b343615b651b198faf326411ce94b8b", 4096, "c9f91b00d307eadf03a03e283e8e37102454dc66a8dd34eda78152ae85cb9806"],
  [2, 160, "20000200401f0000803e0000000404000000", "6be179383b63618b33f139a37d2cd7f10784a4155932b0e6d9d2283692f3e3d2", 4096, "ff959a11678780b9b73b39c22b5b72597b6404b0ca17f1082253a4cb5b7a16ec"],
  [2, 2048, "20000200401f0000803e0000000404000000", "ec22510047657efd49d819bae7a57886a94f3d6ef32dd433a7719c33d4b81d0e", 8192, "2511c45e24cd31e0acd881de170bb34640dcc3000016b23ffe33dfb9a46ae323"],
  [2, 4097, "20000200401f0000803e0000000404000000", "cd6e116b524de9836f651c215149272771e215cdeda548fc594b65b327801a05", 20480, "23a1d37684065ac3bb3c859cf3f8510ab345e354bb5a41c41436175d335a305e"],
] as const;

for (const [channels, count, formatHex, dataHash, decodedBytes, pcmHash] of recordings) {
  it(`encodes ${count} PCM frames to ${channels}-channel Yamaha ADPCM WAV`, async () => {
    const input = Buffer.alloc(count * channels * 2);
    for (let i = 0; i < count * channels; i++) input.writeInt16LE((i * 331) % 60001 - 30000, i * 2);
    const inputArgs = ["-f", "s16le", "-ar", "8000", "-ac", String(channels)];
    const codecArgs = ["-c:a", "adpcm_yamaha"];
    const volume = Volume.fromJSON({ "/in.pcm": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", ...inputArgs, "-i", "/in.pcm", ...codecArgs, "/out.wav"],
      cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out.wav") as Buffer;
    const encoded = chunks(output);
    assert.equal(encoded.get("fmt ")!.toString("hex"), formatHex);
    assert.equal(createHash("sha256").update(encoded.get("data")!).digest("hex"), dataHash);
    assert.equal(encoded.get("fact")!.readUInt32LE(), count);
    if (channels === 1 && count === 160) {
      assert.equal(encoded.get("data")!.length, 1024);
      assert.equal(encoded.get("data")!.subarray(0, 16).toString("hex"), "ffffdf08088000800008000000011010");
    }
    const audio = parseWav(output).tracks[0]!.decodedAudio!;
    assert.equal(audio.channelData[0]!.length * channels * 2, decodedBytes);
    const decoded = Buffer.alloc(decodedBytes);
    for (let i = 0; i < audio.channelData[0]!.length; i++) for (let ch = 0; ch < channels; ch++) {
      const sample = audio.channelData[ch]![i]! * 32768;
      assert.ok(Number.isInteger(sample));
      decoded.writeInt16LE(sample, (i * channels + ch) * 2);
    }
    assert.equal(createHash("sha256").update(decoded).digest("hex"), pcmHash);
    volume.writeFileSync("/in.wav", encodeWav({ sampleRate: 8000, channels: Array.from({ length: channels }, (_, ch) =>
      Float64Array.from({ length: count }, (_, i) => input.readInt16LE((i * channels + ch) * 2) / 32768)) }));
    assert.equal(evalSyncFfmpeg(["-v", "error", "-i", "/in.wav", ...codecArgs, "/sync.wav"], undefined,
      path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
      (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
    assert.deepEqual(chunks(volume.readFileSync("/sync.wav") as Buffer).get("data"), encoded.get("data"));
  });
}
