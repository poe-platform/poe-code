import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n8.1.4-42-g989534991c: stable across 13 single-thread recordings.
test("bundled fspp retains native threshold rounding through EOF", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = inflateSync(Buffer.from("eNrt1LENAEAIAzH2n+zH+glQSiTwte5SpGq+18T5BT9f2ofzze4Awj6cb3YHEPbhfLOP9QHGDJfb", "base64"));
  const expected = inflateSync(Buffer.from("eJztltsKwCAIQO3/P6z6q7FblJfCFcogI3o4bIJyMoArAtqmke7I6EyIk1jIM9rW+Tf35eP+R7obnpulyg+nc3hpPOS/1njs6v9TINF/qYALebf/Bvk39+fd/p/KS/6X/wv+Qxzkp/7qPfyz/+8NmpozIS7Xbw2X+2+Tf3NfPu6/5D99ASjzT/s/O/8BXP1vCsTUny/gYt7pv0n+zf14PXvY/pcRzvpfXhCC//wLoOLT8z989P8ArJKYYA==", "base64"));
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-vf", "fspp=quality=4:qp=3",
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(output.length, 32 * 32 * 4);
  assert.equal(Buffer.compare(output, expected), 0);
});
