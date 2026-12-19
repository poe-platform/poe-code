import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded 32x24 gray input: upstream FFmpeg accepts all six chroma option names
// and produces the same pixels as plain smartblur. Compare on the same backend
// so this checks option handling independently of scaler rounding differences.
const input = Buffer.from(
  "000d1a274b58657296a3b0bde1eefb082c3946537784919ec2cfdce90d1a2734072747679ebede79b0d0f01047670222597999b9f08babcb0222426214345474" +
  "0e4174a76c9fd280cafd30de285b093c86b9679ae492c5f842f023561b4e81b4155ba162bf80c687e42aeb31094f1056b374ba7bd899df25fd43044a2268ae6f" +
  "1c7549a28de6ba8efed22bff6f4317705bb488e1cca0f9cd3d116a3e298256af238f765de0c7ae9518ffe65250371e8a886fdbc2c0a713faf8644b32309c836a" +
  "2aa9a39daea8a29c322c2620312b25a4b5afa9a3b4ae2d2738322c2637b6b0aa313e4b587c8996a3c7d4e1ee121f2c395d6a7784a8b5c2cff3000d1a3e4b5865" +
  "38587898cfef0faae1012141789833538aaacaea21bcdcfc33537393456585a53f72a5d89dd003b1fb2e610f598c3a6db7ea98cb15c3f629732154874c7fb2e5" +
  "468cd293f0b1f7b8155b1c623a804187e4a5ebac09ca10562e74357b5399dfa04da67ad3be17ebbf2f035c30a07448a18ce5b912fdd12afe6e429b6f5ab387e0" +
  "54c0a78e11f8dfc64930178381684fbbb9a00cf3f1d8442b29957c6361cdb49b5bdad4cedfd9d3cd635d5751625c56d5e6e0dad4e5df5e5869635d5768e7e1db" +
  "626f7c89adbac7d4f805121f43505d6a8e9ba8b5d9e6f30024313e4b6f7c89966989a9c9002040db12325272a9c96484bbdbfb1b52ed0d2d6484a4c47696b6d6" +
  "70a3d609ce0134e22c5f92408abd6b9ee81bc9fc46f4275aa45285b87db0e31677bd03c421e228e9468c4d936bb172b815d61cdd3afb41875fa566ac84ca10d1" +
  "7ed7ab04ef481cf060348d61d1a579d2bd16ea432e025b2f9f73cca08be4b81185f1d8bf422910f77a6148b4b29980ecead13d242209755c5ac6ad9492fee5cc" +
  "8c0b05ff100a04fe948e8882938d870617110b0516108f899a948e889918120c93a0adbadeebf8052936435074818e9bbfccd9e60a17243155626f7ca0adbac7" +
  "9abadafa3151710c436383a3dafa95b5ec0c2c4c831e3e5e95b5d5f5a7c7e707a1d4073aff3265135d90c371bbee9ccf194cfa2d7725588bd583b6e9aee11447",
  "hex"
);

async function run(filter: string) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "32x24",
        "-framerate", "4", "-i", "/in", "-vf", filter, "-vsync", "0",
        "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return { ...result, stderr, output: result.exitCode === 0 ? Buffer.from(await readFuseFile(fs, "/out")) : undefined };
  } finally { await fs.destroy(); }
}

test("bundled smartblur accepts chroma names and aliases without changing grayscale luma", async () => {
  const baseline = await run("smartblur");
  assert.equal(baseline.exitCode, 0, baseline.stderr);
  assert.equal(baseline.output!.length, input.length);
  assert.notDeepEqual(baseline.output, input);
  for (const options of [
    "chroma_radius=2", "chroma_strength=.5", "chroma_threshold=-8",
    "cr=2", "cs=.5", "ct=-8",
    // FFmpeg's chroma lower bounds include its inherit-from-luma sentinels.
    "cr=-.9:cs=-2:ct=-31", "cr=5:cs=1:ct=30"
  ]) {
    const result = await run(`smartblur=${options}`);
    assert.equal(result.exitCode, 0, `${options}: ${result.stderr}`);
    assert.equal(result.stderr, "", options);
    assert.deepEqual(result.output, baseline.output, options);
  }
});

test("bundled smartblur retains chroma range checks on grayscale input", async () => {
  for (const options of [
    "chroma_radius=-1", "cr=6", "chroma_strength=-3", "cs=2",
    "chroma_threshold=-32", "ct=31"
  ]) {
    const result = await run(`smartblur=${options}`);
    assert.notEqual(result.exitCode, 0, options);
    assert.ok(result.stderr.includes("out of range"), result.stderr);
  }
});
