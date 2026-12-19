import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Three GBRP frames with repeated coordinates. Full GBRAP output hashes recorded
// from the independent FFmpeg n7.0.2 vf_vectorscope.c pixel oracle, including
// background color fills and peak envelopes retained across frames.
const input = Buffer.from("09092828474766668585a4a43e3e5d5d7c7c9b9bbabad9d973739292b1b1d0d0efef0e0e1a1a3939585877779696b5b54f4f6e6e8d8dacaccbcbeaea8484a3a3c2c2e1e100001f1f2b2b4a4a69698888a7a7c6c660607f7f9e9ebdbddcdcfbfb9595b4b4d3d3f2f211113030", "hex");

for (const [mode, x, y, opacity, envelope, expected] of [
  [0, 1, 2, 0, 3, "fdc236a658c56ec507228d3bf6f7825c87abbd4cc4b4a1c6eb43cf5d3f1402bd"],
  [0, 1, 2, 0.3, 0, "a3733df05d95a48b732adcecbe154c8221722199684be606663ead59a150ec2c"],
  [0, 1, 2, 1, 0, "2a29a5cbca16c7239faad149c4ccca9146b98d27f7fd02fbf80bc313f0ead438"],
  [1, 2, 0, 0, 3, "68c97f258d29bd441d5436bcfd2158206a7e6d1f012f47c0f7cf1fb7e6d12235"],
  [1, 2, 0, 0.3, 0, "9da8ea32ef303dd9ed761b97729617b613427f4eab1624c10bf4a214bff2cf32"],
  [1, 2, 0, 1, 0, "919693529f79e84c79b6877aa33dbb790c5e86bd0366e6a4f6fe7431008c277e"],
  [2, 0, 1, 0, 3, "c7e6b3eb2ac087224f3bc6c0a46a8ee44b76983da3b7924f137d2abfbc8322c2"],
  [2, 0, 1, 0.3, 0, "7bb3b367263fbbe5cb23adaa4fa2334a62922f07be0dbad8b2e70d2f8a2b7631"],
  [2, 0, 1, 1, 0, "09d090d36e0d66ea04245f77b2a180e931459c45bc990fd75a5a953c506da55d"],
  [3, 0, 1, 0, 3, "c7e6b3eb2ac087224f3bc6c0a46a8ee44b76983da3b7924f137d2abfbc8322c2"],
  [3, 0, 1, 0.3, 0, "3d33b415051b9ffb5acd70845c787227cb17ce13d3118a153f2928b9c890b631"],
  [3, 0, 1, 1, 0, "ddc926272f47685df958345035192128b80e336c5a39080faf78af9e1a84eb28"],
  [4, 1, 2, 0, 3, "6da8d162753a29d558a32ce33ad0bec4ee21422194a86b8e71efa19a8e5d6257"],
  [4, 1, 2, 0.3, 0, "9e31423eb217b7487f8a7f024b2772bf0cd6aa6507df27f45c7f2461ac32a2fa"],
  [4, 1, 2, 1, 0, "455aee0f187cd9f5c65ccb4a611e1d14b4f9666b56144924c467e0045481ce6e"],
  [5, 2, 0, 0, 3, "f80f52f297bd33968657529dad6c2f26ecede3e928f5e67a689c847dbdc7ac81"],
  [5, 2, 0, 0.3, 0, "6fd71bd1521176c8dc6f3f9888bd79ca0e0f97f4c5966d943b45699b33dfe1dd"],
  [5, 2, 0, 1, 0, "13311df23a489eb219f89f8caba055a25ac76a22775d8781732940cec61d10c2"]
] as const) {
  test(`bundled vectorscope preserves alpha: mode=${mode}, bgopacity=${opacity}, envelope=${envelope}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gbrp",
          "-video_size", "6x2", "-framerate", "4", "-i", "/in", "-vf",
          `vectorscope=mode=${mode}:x=${x}:y=${y}:intensity=0.1:bgopacity=${opacity}:envelope=${envelope}`,
          "-fps_mode", "passthrough", "-pix_fmt", "gbrap", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, 3 * 4 * 256 * 256);
      assert.equal(createHash("sha256").update(output).digest("hex"), expected);
      for (let frame = 0; frame < 3; frame++) {
        const alpha = output.subarray((frame * 4 + 3) * 65536, (frame + 1) * 4 * 65536);
        assert.equal(alpha[0], opacity === 0.3 ? 76 : opacity * 255);
        assert.equal(alpha.filter(value => value === 255).length,
          opacity === 1 ? 65536 : 6 * (envelope ? frame + 1 : 1));
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
