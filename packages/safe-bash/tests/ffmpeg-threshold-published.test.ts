import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled threshold maps four native high-depth inputs with plane and timeline selection", async () => {
  // Two 4x2 YUV420P10LE frames: eight luma and two samples per chroma plane.
  // FFmpeg n7.0.2 chooses input 2 at equality (n5.1.4 used strict less-than).
  // Input 2 deliberately has larger samples than input 3; these are replacements.
  const inputs = [
    "2d013e014f016001710182019301a401660177019f01b0014c015d016e017f019001a101b201c30185019601be01cf01",
    "2c013e0150016001700182019401a401650177019e01b0014b015d016f017f018f01a101b301c30184019601bd01cf01",
    "56016701780189019a01ab01bc01cd018f01a001c801d901750186019701a801b901ca01db01ec01ae01bf01e701f801",
    "080119012a013b014c015d016e017f01410152017a018b012701380149015a016b017c018d019e01600171019901aa01"
  ].map(hex => Buffer.from(hex, "hex"));
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [index, bytes] of inputs.entries()) await writeFuseFile(fs, `/in${index}`, bytes);
    for (const [options, hex] of [
      ["planes=15", "08016701780189014c01ab01bc01cd014101a0017a01d901270186019701a8016b01ca01db01ec016001bf019901f801"],
      ["planes=1", "08016701780189014c01ab01bc01cd01660177019f01b001270186019701a8016b01ca01db01ec0185019601be01cf01"],
      ["planes=15:enable=0", inputs[0]!.toString("hex")]
    ] as const) {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        args: ["-v", "error", "-y", ...inputs.flatMap((_, index) => [
          "-f", "rawvideo", "-pix_fmt", "yuv420p10le", "-s", "4x2", "-r", "5", "-i", `/in${index}`
        ]), "-filter_complex", `[0:v][1:v][2:v][3:v]threshold=${options}[selected]`,
        "-map", "[selected]", "-fps_mode", "passthrough", "-pix_fmt", "yuv420p10le", "-f", "framehash", "/out"]
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
      const lines = output.trim().split("\n");
      assert.ok(lines.includes("#tb 0: 1/5"), output);
      assert.ok(lines.includes("#dimensions 0: 4x2"), output);
      const expected = Buffer.from(hex, "hex");
      assert.deepEqual(lines.filter(line => !line.startsWith("#"))
        .map(line => line.split(",").map(field => field.trim())),
      [0, 1].map(pts => ["0", String(pts), String(pts), "1", "24",
        createHash("sha256").update(expected.subarray(pts * 24, (pts + 1) * 24)).digest("hex")]), options);
    }
    for (const [index, bytes] of inputs.entries()) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, `/in${index}`)), bytes);
    }
  } finally { await fs.destroy(); }
});
