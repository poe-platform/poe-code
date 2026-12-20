import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 samples and packet checksums: four spatial frames yield
// six alternating eyes. The last source frame stays buffered and is dropped.
// Tiny half-size controls also check square-input SAR and unchanged mono timing.
for (const [pixelFormat, filter, inputSize, outputSize, rate, sar, inputHex, expectedHex, checksums] of [
  ["rgb24", "stereo3d=in=sbsl:out=al", "4x4", "2x4", 8, "0/1", "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a7536414c3d4853444f5a4b566149545f505b6657626d5e69745c6772636e796a7580717c876f7a8576818c7d8893848f9a5b6671626d7869747f707b866e798475808b7c8792838e99818c9788939e8f9aa596a1ac949faa9ba6b1a2adb8a9b4bf808b9687929d8e99a495a0ab939ea99aa5b0a1acb7a8b3bea6b1bcadb8c3b4bfcabbc6d1b9c4cfc0cbd6c7d2ddced9e4", "111c2718232e242f3a2b364137424d3e49544a5560515c671f2a3526313c323d4839444f45505b4c576258636e5f6a7536414c3d485349545f505b665c6772636e796f7a8576818c444f5a4b566157626d5e69746a7580717c877d8893848f9a5b6671626d786e798475808b818c9788939e949faa9ba6b169747f707b867c8792838e998f9aa596a1aca2adb8a9b4bf", [935724448, 1210975984, 1663174936, 1938426472, 2390625424, 2665876960]],
  ["rgb24", "stereo3d=in=sbsl:out=ar", "4x4", "2x4", 8, "0/1", "111c2718232e1f2a3526313c242f3a2b3641323d4839444f37424d3e495445505b4c57624a5560515c6758636e5f6a7536414c3d4853444f5a4b566149545f505b6657626d5e69745c6772636e796a7580717c876f7a8576818c7d8893848f9a5b6671626d7869747f707b866e798475808b7c8792838e99818c9788939e8f9aa596a1ac949faa9ba6b1a2adb8a9b4bf808b9687929d8e99a495a0ab939ea99aa5b0a1acb7a8b3bea6b1bcadb8c3b4bfcabbc6d1b9c4cfc0cbd6c7d2ddced9e4", "1f2a3526313c323d4839444f45505b4c576258636e5f6a75111c2718232e242f3a2b364137424d3e49544a5560515c67444f5a4b566157626d5e69746a7580717c877d8893848f9a36414c3d485349545f505b665c6772636e796f7a8576818c69747f707b867c8792838e998f9aa596a1aca2adb8a9b4bf5b6671626d786e798475808b818c9788939e949faa9ba6b1", [1210975984, 935724448, 1938426472, 1663174936, 2665876960, 2390625424]],
  ["gbrp", "stereo3d=in=sbsl:out=al", "4x4", "2x4", 8, "0/1", "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f41484f56545b6269676e757c7a81888f4c535a615f666d7472798087858c939a363d444b4950575e5c636a716f767d84666d747b7980878e8c939aa19fa6adb471787f86848b9299979ea5acaab1b8bf5b6269706e757c8381888f96949ba2a98b9299a09ea5acb3b1b8bfc6c4cbd2d9969da4aba9b0b7bebcc3cad1cfd6dde480878e95939aa1a8a6adb4bbb9c0c7ce", "1c232f364249555c272e3a414d5460671118242b373e4a512a313d445057636a353c484f5b626e751f263239454c585f4148545b676e7a814c535f667279858c363d49505c636f764f566269757c888f5a616d748087939a444b575e6a717d84666d79808c939fa67178848b979eaab15b626e758188949b747b878e9aa1adb47f869299a5acb8bf69707c838f96a2a9", [1148323232, 1423574768, 1875773720, 2151025256, 2603224208, 2878475744]],
  ["gbrp", "stereo3d=in=sbsl:out=ar", "4x4", "2x4", 8, "0/1", "1c232a312f363d4442495057555c636a272e353c3a41484f4d545b6260676e7511181f26242b3239373e454c4a51585f41484f56545b6269676e757c7a81888f4c535a615f666d7472798087858c939a363d444b4950575e5c636a716f767d84666d747b7980878e8c939aa19fa6adb471787f86848b9299979ea5acaab1b8bf5b6269706e757c8381888f96949ba2a98b9299a09ea5acb3b1b8bfc6c4cbd2d9969da4aba9b0b7bebcc3cad1cfd6dde480878e95939aa1a8a6adb4bbb9c0c7ce", "2a313d445057636a353c484f5b626e751f263239454c585f1c232f364249555c272e3a414d5460671118242b373e4a514f566269757c888f5a616d748087939a444b575e6a717d844148545b676e7a814c535f667279858c363d49505c636f76747b878e9aa1adb47f869299a5acb8bf69707c838f96a2a9666d79808c939fa67178848b979eaab15b626e758188949b", [1423574768, 1148323232, 2151025256, 1875773720, 2878475744, 2603224208]],
  ["rgb24", "setsar=1,stereo3d=in=sbs2l:out=al", "2x2", "1x2", 8, "2/1", "0102030405060708090a0b0c0102030405060708090a0b0c", "0102030708090405060a0b0c", [4849694, 8978480]],
  ["rgb24", "setsar=1,stereo3d=in=sbs2l:out=mr", "2x2", "1x2", 4, "2/1", "0102030405060708090a0b0c0102030405060708090a0b0c", "0405060a0b0c0405060a0b0c", [8978480, 8978480]],
  ["rgb24", "setsar=1,stereo3d=in=sbs2r:out=al", "2x2", "1x2", 8, "2/1", "0102030405060708090a0b0c0102030405060708090a0b0c", "0405060a0b0c010203070809", [8978480, 4849694]],
  ["rgb24", "setsar=1,stereo3d=in=sbs2r:out=mr", "2x2", "1x2", 4, "2/1", "0102030405060708090a0b0c0102030405060708090a0b0c", "010203070809010203070809", [4849694, 4849694]],
  ["rgb24", "setsar=1,stereo3d=in=ab2l:out=al", "2x2", "2x1", 8, "1/2", "0102030405060708090a0b0c0102030405060708090a0b0c", "0102030405060708090a0b0c", [3670037, 11927609]],
  ["rgb24", "setsar=1,stereo3d=in=ab2l:out=mr", "2x2", "2x1", 4, "1/2", "0102030405060708090a0b0c0102030405060708090a0b0c", "0708090a0b0c0708090a0b0c", [11927609, 11927609]],
  ["rgb24", "setsar=1,stereo3d=in=ab2r:out=al", "2x2", "2x1", 8, "1/2", "0102030405060708090a0b0c0102030405060708090a0b0c", "0708090a0b0c010203040506", [11927609, 3670037]],
  ["rgb24", "setsar=1,stereo3d=in=ab2r:out=mr", "2x2", "2x1", 4, "1/2", "0102030405060708090a0b0c0102030405060708090a0b0c", "010203040506010203040506", [3670037, 3670037]]
] as const) {
  for (const format of ["rawvideo", "framecrc"]) {
    test(`bundled ${filter} preserves ${pixelFormat} samples, timing and SAR in ${format}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const input = Buffer.from(inputHex, "hex");
        await writeFuseFile(fs, "/in", input);
        let stderr = "";
        const result = await createFfmpegCommand({ limits: { maxInputBytes: 4096, maxOutputBytes: 4096 } }).execute({
          command: "ffmpeg", args: ["-hide_banner", "-nostats", "-v", "error",
            "-f", "rawvideo", "-pix_fmt", pixelFormat, "-s", inputSize, "-r", "4", "-i", "/in",
            "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        const expected = Buffer.from(expectedHex, "hex");
        if (format === "rawvideo") {
          assert.deepEqual(output, expected);
        } else {
          const lines = output.toString().trim().split("\n");
          assert.deepEqual(lines.filter(line => line.startsWith("#") && !line.startsWith("#software:")), [
            `#tb 0: 1/${rate}`, "#media_type 0: video", "#codec_id 0: rawvideo",
            `#dimensions 0: ${outputSize}`, `#sar 0: ${sar}`
          ]);
          assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
            checksums.map((checksum, index) => [0, index, index, 1, expected.length / checksums.length, checksum]));
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
