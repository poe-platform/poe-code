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
      "sobel=planes=1:scale=0.25:delta=3": "0300c121dd138f39634cad50b4206e6663554a61893fdb6ae30c742d3f2a17830300c121dd138f39634cad50b4206e6663554a61893fdb6ae30c742d3f2a17830300c121dd138f39634cad50b4206e6663554a61893fdb6ae30c742d3f2a1783",
      "sobel=planes=15:scale=0.5:delta=-3": "00007943b1271573bd9852a16041d3ccbdaa8cc2097fadd5bd19e05a7554ffff00007943b1271573bd9852a16041d3ccbdaa8cc2097fadd5bd19e05a7554ffff00007943b1271573bd9852a16041d3ccbdaa8cc2097fadd5bd19e05a7554ffff"
    }
  },
  {
    "size": "7x5",
    "input": "0000541f723f5a600c8288a4cec7deebb8105c36ca5c028404acd0d466fec628f053e47fa2ac2ada7c0898377e672e98a8c9ecfbfa2ed2627497e0cc1603163ae07174aad2e3fa1dec58a8942ed17e0e984c7c8b2acba20be44cf08ec6d16615d059049f02e5ca2b5c73b8bbde04ce4e88990ce55a31727e54cc001b766ab6bac00b945d32b09a03cc57c8ac8e021e5978b09c088a6142bbc415107126cd062ab08724e662456aa53c06d8673eca6e2d68912cf6ba5b12c234292091d6f95663a0cdb43892a43a11ac7ee8ecee5bbecb583c",
    "outputs": {
      "sobel=planes=1:scale=0.25:delta=3": "03000b3b8f462348b7494b4b0c26ef83958acb4ed253f559c1132584c32ee16c00836f8cca3d4b75808e971ede2f1b26c1798b40975a1199a262d25ead78afb3f956ee4b5f8b0300cf03cb7da700137f8702aa4193865562c04e124bb1818038505de753dc919c3de290a36e116d3d4bcb5e328925290b5b3272cf26fb78125c0b83ad631620a0747a66df6903007333ff4a9b362f384346be223709d83a194a8246194e89576d4a7b29ef4c8227ab32ce4852362866df232e1b1b91474e6c16293ccc98c01a362fb6d9ae27b1246922cf90",
      "sobel=planes=15:scale=0.5:delta=-3": "00000d76158d3d9065938d960f4cffffffff8d9d9ba7e1b37a27ffff7d5dbad9ffffffff8b7b8eeaffff253db35f2d4c79f30d8125b5ffff3bc59bbd51f1ffffeaadd397ffff000095078dfb45011dfe05054b83ffffa1c4789d1c96fffff87097bac5a7ffff2f7bffff3ddd1ada72968dbdffff41520db65ce4954deef11bb8ffff51c7244038e9ecccb6d30000dd66f5952d6d55707d8c73456512a7752a94fb8c299c09afd194ed52d599fc4e4d6594919b6c48ccb5475336ffff869cd02c4978ffff7735645effff544f5949c944ffff"
    }
  }
];

for (const { size, input, outputs } of samples) {
  for (const [filter, expected] of Object.entries({ ...outputs, null: input, "sobel=planes=0": input })) {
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
