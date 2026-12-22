import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled dnn_processing applies a named RGB24 Square model", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Uint8Array.from({ length: 16 * 16 * 3 }, (_, i) => (37 * i + 19) % 256);
  // TensorFlow GraphDef: float32 x [1, -1, -1, 3] -> Square y.
  const model = Buffer.from("0a4c0a0178120b506c616365686f6c6465722a0b0a056474797065120230012a2d0a05736861706512243a2212020801120b08ffffffffffffffffff01120b08ffffffffffffffffff01120208030a170a017912065371756172651a01782a070a015412023001", "hex");
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/m.pb", model);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "16x16",
      "-framerate", "4", "-i", "/in", "-vf", "dnn_processing=model=/m.pb:input=x:output=y",
      "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/out"), input.map(v => Math.round(v * v / 255)));
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
  assert.deepEqual(await readFuseFile(fs, "/m.pb"), new Uint8Array(model));
});
