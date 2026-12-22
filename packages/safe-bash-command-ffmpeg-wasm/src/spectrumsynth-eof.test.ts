import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Two full 32-column spectra, 64 samples per window and no overlap yield
// 4096 silent PCM16 samples. A staged final frame must be paired before EOF.
test("spectrumsynth consumes both paired gray spectra before EOF", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = new Uint8Array(32 * 32 * 2);
  await writeFuseFile(fs, "/mag", input);
  await writeFuseFile(fs, "/phase", input);
  let stderr = "";
  let reserved = 0;
  let checks = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error",
      "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "32x32", "-framerate", "4", "-i", "/mag",
      "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "32x32", "-framerate", "4", "-i", "/phase",
      "-filter_complex", "[0:v][1:v]spectrumsynth=sample_rate=8000:scale=lin:win_func=rect:overlap=0[a]", "-map", "[a]",
      "-bitexact", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/out"), new Uint8Array(8192));
  assert.deepEqual(await readFuseFile(fs, "/mag"), input);
  assert.deepEqual(await readFuseFile(fs, "/phase"), input);
  assert.ok(checks > 1);
  assert.equal(reserved, 0);
});
