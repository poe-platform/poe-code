import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// @ffmpeg/core 0.12.10: five 128-sample stereo segments at 8000 Hz,
// explicitly framed into ten 64-sample blocks before measuring phase.
const input = Buffer.alloc(640 * 4);
for (let i = 0; i < 640; i++) {
  input.writeInt16LE(3000, i * 4);
  input.writeInt16LE([3000, -3000, 1500, -1500, 0][Math.floor(i / 128)]!, i * 4 + 2);
}
const metadata = Array.from({ length: 10 }, (_, frame) => {
  const pts = frame * 64;
  const phase = ["1.000000", "-1.000000", "0.800000", "-0.800000", "0.000000"][Math.floor(frame / 2)];
  return `frame:${frame}    pts:${String(pts).padEnd(7)} pts_time:${pts / 8000}\nlavfi.aphasemeter.phase=${phase}\n`;
}).join("");

async function run(options: string) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", `asetnsamples=n=64:p=0,aphasemeter=video=0${options},ametadata=print:file=/meta`,
        "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stderr,
      output: result.exitCode === 0 ? Buffer.from(await readFuseFile(fs, "/out")) : undefined,
      metadata: result.exitCode === 0 ? new TextDecoder().decode(await readFuseFile(fs, "/meta")) : undefined };
  } finally { await fs.destroy(); }
}

test("audio-only aphasemeter display settings preserve exact PCM and all phase frames", async () => {
  for (const option of ["", ":rate=50", ":size=320x64", ":rc=3", ":gc=9", ":bc=4", ":mpc=red",
    ":r=50:s=320x64:rc=3:gc=9:bc=4:mpc=red"]) {
    const result = await run(option);
    assert.equal(result.exitCode, 0, `${option}: ${result.stderr}`);
    assert.deepEqual(result.output, input, option);
    assert.equal(result.metadata, metadata, option);
  }
});

test("audio-only aphasemeter still validates display option values", async () => {
  for (const option of ["rate=0", "rate=invalid", "size=0x64", "size=invalid", "rc=-1", "gc=256", "bc=invalid"]) {
    const result = await run(`:${option}`);
    assert.notEqual(result.exitCode, 0, option);
    assert.ok(result.stderr.includes("aphasemeter"), result.stderr);
  }
});
