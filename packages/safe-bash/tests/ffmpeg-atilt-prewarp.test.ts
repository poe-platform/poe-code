import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Independent native-order arithmetic oracle, qualified against FFmpeg 5.1.4
// WASM. Hashes cover every PCM16 sample, including rounding near the tangent pole.
for (const [rate, channels, frames, positiveHash, negativeHash] of [
  [8000, 1, 257,
    "ebf4a79abef6ca24adfa4885b1595ecc7caa7dd8f58fb6e8cb72891e62ce85c1",
    "32b9fbf70ad235f3ea24e71afd28e6ab908993bd972e9224b94cfb53607795b8"],
  [8000, 1, 4099,
    "29957e896469032e373c95df5e4a81003959bfb73c9cde282098af404f15b379",
    "9cbe8dd380a4b7be7482a1536acbcd2674ca47f39380d63aa16c3455e90ab44d"],
  [8000, 2, 257,
    "a9e10a0618f2a60ad9e75b70a20157721ae94a6178d37a947ed5a2e870aceba2",
    "0f34fa1da71bea5830caad4f4a734936cfcc47944ac5f09650a5f1d25b2467a0"],
  [8000, 2, 4099,
    "2b7d73df9fc28ac824c185ed0bde60c648401d5e8f1224d799464a91f403fdd0",
    "e7446a0cdad5a6c1d622e87cfe0ecb8680a4a0320128064bf0b987c4d5185ca5"],
  [44100, 1, 257,
    "359e743c331e0c68d8594cc8fda0a2e8019c6a81870d60020513df1c2123f5b3",
    "cf7b390d699b96d6f0f196bd9550af5498da7e253767473c57eb822d6e4557c5"],
  [44100, 1, 4099,
    "d2712a3e41b0f9ea6ea3a6c9af93d127af357a3f0083145089ce14158a6468f0",
    "344d289bdd669913ebdbbffb47d9977543ce97d0539925f822078161a22cbf4e"],
  [44100, 2, 257,
    "c20ddf784fc301fb72850880a7c01ad8eb066aee9c79580fb30b0271b3b83183",
    "ad0fbe470b5badcd1ac96faf327d5e09326af28a3f42772bd7e235faf99e20e2"],
  [44100, 2, 4099,
    "12e1edda0adfe76cf0be3df423f705e7986afbf19d7b4e9e59e8d8990f85fcff",
    "d81ad6c5a8ac4fc1aa29de510890db2116198292f9502c13903af0f382ae6c54"]
] as const) {
  for (const [filter, expectedHash] of [
    ["atilt=freq=1000:slope=0.6:width=1000:order=5:level=0.7", positiveHash],
    ["atilt=freq=2000:slope=-0.5:width=2000:order=10:level=1", negativeHash]
  ] as const) {
    test(`bundled ${filter} preserves exact PCM16 at ${rate} Hz, ${channels} channels, ${frames} frames`, async () => {
      const input = Buffer.alloc(frames * channels * 2);
      for (let i = 0; i < frames; i++) {
        for (let channel = 0; channel < channels; channel++) {
          const sample = ((i * 53 + channel * 71) % 509 - 254) * 31 + (i % 97 < 48 ? 700 : -700);
          input.writeInt16LE(sample, (i * channels + channel) * 2);
        }
      }
      const fs = createMemoryFuseFileSystem();
      let stderr = "";
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg",
          args: ["-v", "error", "-y", "-f", "s16le", "-ar", String(rate), "-ac", String(channels),
            "-i", "/in", "-af", filter, "-f", "s16le", "/out"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.length, input.length);
        assert.equal(createHash("sha256").update(output).digest("hex"), expectedHash);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
