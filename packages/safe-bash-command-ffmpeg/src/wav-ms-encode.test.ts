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
  [1, 1, 32, "02000100401f00002000040020003400070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "59dc60df2c713050426f51378209a8783a49500bd3b902455f0fedae95210f55", 104, "c4123aa147f85d4d27f8ba830c9dced88c961c12d1b866c22fca059940a3a883"],
  [1, 1, 1024, "02000100401f0000000404002000f407070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "e0b9e984e8b29eb2aca5baed569a3e2b50b8af7c95e51b65f8057405efb699e0", 4072, "b6479c21258b3825a33bbd2dc2715edd5d3a3e39d34fd501c4f5d002a69d13ee"],
  [1, 1, 8192, "02000100401f0000002004002000f43f070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "7a4e72b8c5ae1be90aa7a7af861a07727f0f977e317cb3d8e0cbfb3b171147aa", 32744, "14c853ac72ba8e6912ea28831f8a4c60bdfabb69fab866b4a6a6f04fe98e21ab"],
  [1, 160, 32, "02000100401f00002000040020003400070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "788a1ec9b7c3e3074744776c022a56885a93b729f1ced115a1fea110c0f203b6", 416, "337925a2ba4dcd7d41f53b3482d900cf9e6708a996181be3810aa63b80652ffa"],
  [1, 160, 1024, "02000100401f0000000404002000f407070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "bac284d7089205a4e50dd93f032b1b8cd11bb812b7075457374f04971705d2fd", 4072, "42b2f8b3ef9bff2240b59c7070c2ec35d72dfe9787f60ced2a44663330a160ce"],
  [1, 160, 8192, "02000100401f0000002004002000f43f070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "376965be341b2e6fd16603a47495c326459d8cbd2c6a5aee81d48a3e330d4d0b", 32744, "a3f7b22784150eb118a5f639f54ff5e0aea862a49ca45b56757ddc6a8ef17279"],
  [1, 4097, 32, "02000100401f00002000040020003400070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "726cf9125145e3d1da5901936a2cd78114168d75351bc81e7de2935a62fecc07", 8216, "0803217c3dd961f043655e67a3c90d7befeae064deaed72dd1be7f3ff103c6a8"],
  [1, 4097, 1024, "02000100401f0000000404002000f407070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "cebb7ec8ca6b0b68cd443755ee3fac2245bdee671089c8ba7611c1757b84e806", 12216, "8262fa39bedf30fff20754ad162976ee8bb98746e9fd00791657776998798c60"],
  [1, 4097, 8192, "02000100401f0000002004002000f43f070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "81b18d86b1d4fadd1d32721f3f1dc5ed7b6a0eae240465417d63cc13189fc8a5", 32744, "abc54709586ca8a96709dbed4a3b9db6ed5bb640f975179c9f45f27ccdb8b2af"],
  [2, 1, 32, "02000200401f00002000040020001400070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "34135ccf287d8c4d2c19de0b68a3d7e0e575928c83c778435a28bb1f9bf12e36", 80, "dc578e44732fe9849045d09491d15cd1db6f425e5b153b99ac2637ba6d0d9e2a"],
  [2, 1, 1024, "02000200401f0000000404002000f403070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "30eaf7dba9dcb1b28c279ca1d812aec47113a5d7560ee19b2c53a8bd0a48de4f", 4048, "a76ba12ea092393f9a72b4ffb6c1d195d7847f71d9751b27b1b6b9d43781837e"],
  [2, 1, 8192, "02000200401f0000002004002000f41f070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "711f58092ed5656cb3492233a92620b072a6d864c07d157607e4393c6a5aa3f9", 32720, "26ad0740e36494a77b4245720418a640e4d1d36e4c4626d1c7b03e1c26b1d18c"],
  [2, 160, 32, "02000200401f00002000040020001400070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "c4378cc469c533cb7e6d491b454f1248c409a8948871323ed04b5559aeeaade2", 640, "88d32abd613b79d35f84ddfe7931d49911572156944d6b12669b56be23fc1c2e"],
  [2, 160, 1024, "02000200401f0000000404002000f403070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "83c983efcad7889721fd1b569a3794cafe5ba05ecc2c6bc69efe689b69448dba", 4048, "18b6761651171b71c4de97273ea54599ae0d925d52c55a00ede8df4e6c09c9fb"],
  [2, 160, 8192, "02000200401f0000002004002000f41f070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "0a7fa65460f62e9e190737fb2d2c1dd78211e162ef84900e6b92d66595be076c", 32720, "94d1ccbf95855be83d2739d215e27164cfdd377c0446d9892951480372e41b6e"],
  [2, 4097, 32, "02000200401f00002000040020001400070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "06e53a377f224dec33371205fc1c73ff0946d0889587b1093fbedb1598e426d8", 16400, "dbd325328b57e2e3b3e4461919a1a59fdb2b9d20969256459f6c992f835482b4"],
  [2, 4097, 1024, "02000200401f0000000404002000f403070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "47a4ceaf59f6b3d6d17acdff04a55c9f631eded114101c0d5ff16e29fe3a577c", 20240, "ead7ab5d8d6e2c5f65d0e87fa09e42d25af8907333ba291be572be9691f92c37"],
  [2, 4097, 8192, "02000200401f0000002004002000f41f070000010000000200ff00000000c0004000f0000000cc0130ff880118ff", "8e3cc7f8dcb867387687a338af9fc64d3887e7e043e04ebd24ca31c1bea9332e", 32720, "85293841e1f139da1ccf8c0b7b4647c944203db05fbc3a9c05aa642dbc561767"],
] as const;

for (const [channels, count, blockSize, formatHex, dataHash, decodedBytes, pcmHash] of recordings) {
  it(`encodes ${count} PCM frames to ${channels}-channel Microsoft ADPCM WAV with ${blockSize}-byte blocks`, async () => {
    const input = Buffer.alloc(count * channels * 2);
    for (let i = 0; i < count * channels; i++) input.writeInt16LE((i * 331) % 60001 - 30000, i * 2);
    const inputArgs = ["-f", "s16le", "-ar", "8000", "-ac", String(channels)];
    const codecArgs = ["-c:a", "adpcm_ms", "-block_size", String(blockSize)];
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
    // FFmpeg 7 wrote the requested 128 kbit/s header rate; newer releases
    // derive it from block geometry. Keep that compatibility value while
    // comparing codec fields and encoded samples against the recorded reference.
    assert.equal(encoded.get("fmt ")!.readUInt32LE(8), 16000);
    assert.equal(Buffer.concat([encoded.get("fmt ")!.subarray(0, 8), encoded.get("fmt ")!.subarray(12)]).toString("hex"), formatHex);
    assert.equal(createHash("sha256").update(encoded.get("data")!).digest("hex"), dataHash);
    assert.equal(encoded.get("fact")!.readUInt32LE(), count);
    if (channels === 1 && count === 160 && blockSize === 1024) {
      assert.equal(encoded.get("data")!.length, 1024);
      assert.equal(encoded.get("data")!.subarray(0, 16).toString("hex"), "0010001b8cd08a777122232334343334");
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
