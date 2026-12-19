import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";

// FFmpeg 5.1.4 (@ffmpeg/core 0.12.10 WASM), three gray16le frames at 4 fps.
// Full outputs retain low bytes, every border pixel, and upper/lower clipping.
const samples = [
  {
    "size": "4x4",
    "input": "0000c41d7a42226ebca048dac61a366298b0ec0532626ac5942fb0a0be18be97630e272cdd50857c1fafabe829299970fbbe4f149570cdd3f73d13af212721a6c61c8a3a405fe88a82bd0ef78c37fc7e5ecdb222f87e30e25a4c76bd843584b4",
    "outputs": {
      "kirsch=planes=1:scale=0.25:delta=3": "03fe74e88c606752fffffffff6eaffffffff1e9ec6826198ffffffffffffc2ed03fe74e88c606752fffffffff6eaffffffff1e9ec6826198ffffffffffffc2ed03fe74e88c606752fffffffff6eaffffffff1e9ec6826198ffffffffffffc2ed",
      "kirsch=planes=15:scale=0.5:delta=-3": "ffffffff10c1c5a4ffffffffffffffffffffffffffffffffffffffffffffffffffffffff10c1c5a4ffffffffffffffffffffffffffffffffffffffffffffffffffffffff10c1c5a4ffffffffffffffffffffffffffffffffffffffffffffffff"
    }
  },
  {
    "size": "7x5",
    "input": "0000541f723f5a600c8288a4cec7deebb8105c36ca5c028404acd0d466fec628f053e47fa2ac2ada7c0898377e672e98a8c9ecfbfa2ed2627497e0cc1603163ae07174aad2e3fa1dec58a8942ed17e0e984c7c8b2acba20be44cf08ec6d16615d059049f02e5ca2b5c73b8bbde04ce4e88990ce55a31727e54cc001b766ab6bac00b945d32b09a03cc57c8ac8e021e5978b09c088a6142bbc415107126cd062ab08724e662456aa53c06d8673eca6e2d68912cf6ba5b12c234292091d6f95663a0cdb43892a43a11ac7ee8ecee5bbecb583c",
    "outputs": {
      "kirsch=planes=1:scale=0.25:delta=3": "e474127c63632857ed4ab23e9419ffffffff4a5a6e7b929cffffffff18fcffffffffffffffffffffffffffffffffffffffffffffffffffffffff59c3ffffffffffffffffffff6c8619c0fffffbeb38695d903394ffff46c36a97ffff22e0ffff33efffffffffffffa6655a78bef76456ffffffffb2e4ffff06ebffffffffffff21c7ffffffff5ed5ffff56a60480ffff2576ffffffff008fffffffffa6cd76a4bef46aaceee0ffffffffdad6ffff3eda7ee526bbffffc7c7ffffffff62f2ffff1adcdda980aa8eb09fcc4d701ad1284e02ff",
      "kirsch=planes=15:scale=0.5:delta=-3": "bfe91cf8bec648aed2955c7d2033ffffffff8bb4d3f6ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff68d2ffffffffffffffffffffffffffffffffffffffffffffffff43cbabf0ffffc0acffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff42ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff91e0ffff479cffff"
    }
  }
];

for (const { size, input, outputs } of samples) {
  for (const [filter, expected] of Object.entries({ ...outputs, null: input, "kirsch=planes=0": input })) {
    test(`bundled ffmpeg ${filter} retains gray16le samples at ${size}`, async t => {
      const bytes = Buffer.from(input, "hex");
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", bytes);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray16le",
          "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "gray16le", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(data) { stderr += new TextDecoder().decode(data); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), bytes);
    });
  }
}
