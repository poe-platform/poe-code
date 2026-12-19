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
      "roberts=planes=1:scale=0.25:delta=3": "35103510c230f11435103510c230f1140a2d0a2d2835931e3333333316294d2835103510c230f11435103510c230f1140a2d0a2d2835931e3333333316294d2835103510c230f11435103510c230f1140a2d0a2d2835931e3333333316294d28",
      "roberts=planes=15:scale=0.5:delta=-3": "622062207c61d929622062207c61d9290b5a0b5a476a1e3d5d665d6623529150622062207c61d929622062207c61d9290b5a0b5a476a1e3d5d665d6623529150622062207c61d929622062207c61d9290b5a0b5a476a1e3d5d665d6623529150",
      "roberts=scale=10:delta=-30": "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
      "roberts=scale=0.25:delta=-10000": "00000000af09000000000000af090000f705f705150e0000200c200c03023a0100000000af09000000000000af090000f705f705150e0000200c200c03023a0100000000af09000000000000af090000f705f705150e0000200c200c03023a01"
    }
  },
  {
    "size": "7x5",
    "input": "0000541f723f5a600c8288a4cec7deebb8105c36ca5c028404acd0d466fec628f053e47fa2ac2ada7c0898377e672e98a8c9ecfbfa2ed2627497e0cc1603163ae07174aad2e3fa1dec58a8942ed17e0e984c7c8b2acba20be44cf08ec6d16615d059049f02e5ca2b5c73b8bbde04ce4e88990ce55a31727e54cc001b766ab6bac00b945d32b09a03cc57c8ac8e021e5978b09c088a6142bbc415107126cd062ab08724e662456aa53c06d8673eca6e2d68912cf6ba5b12c234292091d6f95663a0cdb43892a43a11ac7ee8ecee5bbecb583c",
    "outputs": {
      "roberts=planes=1:scale=0.25:delta=3": "5b375b37610ca80cf00c370d7e0d5b375b37610ca80cf00c370d7e0d854c854c540e9b0ee20e2a0f6a35be36be3647108e10d5107f340236f311f311e8338112c8122a3557131c321c3221166816783399313e171c321c3221166816783399313e17fd32fd321b315b18a318a4413119c019c01987404f1a961ab03f251ba62fa62f5f31431c592f1631191d9b1f9b1f452e11307120092ed82f9b1f9b1f452e11307120092ed82f8f218f21a32fac2d6522712f7a2d5a2d5a2dca23262f2e2da024a63517351735be25052641349426b233",
      "roberts=planes=15:scale=0.5:delta=-3": "ad6ead6eba184819d719651af41aad6ead6eba184819d719651af41a029902999f1c2e1dbc1d4b1ecb6a736d736d85201421a221f568fc6bdd23dd23c767fa2488254b6aa6262f642f64392cc72ce8662963732e2f642f64392cc72ce8662963732ef265f2652d62ae303d3140835a3278337833058195342435587f4236445f445fb6627d38aa5e2362293a2e3f2e3f825c1960da40095ca85f2e3f2e3f825c1960da40095ca85f154315433d5f505bc144da5eeb5aac5aac5a8b47445e545a3849436b256a256a734b024c79681f4d5b67",
      "roberts=scale=10:delta=-30": "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
      "roberts=scale=0.25:delta=-10000": "48104810000000000000000000004810481000000000000000000000722572250000000000000000570eab0fab0f0000000000006c0def0e00000000d50c00000000170e0000090b090b00000000650c860a0000090b090b00000000650c860a0000ea0bea0b080a00000000911a0000000000007419000000009d180000930893084c0a00004608030a0000000000003207fe080000f606c508000000003207fe080000f606c508000000009008990600005e08670647064706000013081b060000930e040e040e000000002e0d00009f0c"
    }
  }
];

for (const { size, input, outputs } of samples) {
  for (const [filter, expected] of Object.entries({ ...outputs, null: input, "roberts=planes=0": input })) {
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
