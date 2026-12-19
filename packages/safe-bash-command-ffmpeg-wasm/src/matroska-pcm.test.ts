import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

test("FFmpeg rejects Matroska PCM64BE without writing output and retains PCM16LE", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfmpegCommand();
  const run = async (args: string[]) => {
    let stderr = "";
    const result = await command.execute({ command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } });
    return { ...result, stderr };
  };
  try {
    const input = Buffer.alloc(2050);
    for (let i = 0; i < 1025; i++) input.writeInt16LE((733 * i) % 16384 - 8192, i * 2);
    await writeFuseFile(fs, "/in", input);
    const args = ["-v", "error", "-y", "-f", "s16le", "-ar", "48000", "-ac", "1", "-i", "/in"];
    // Recorded FFmpeg 5.1.4 rejects pcm_s64be: no Matroska/WAV codec tag exists.
    const rejected = await run([...args, "-c:a", "pcm_s64be", "-f", "matroska", "/out.mkv"]);
    assert.notEqual(rejected.exitCode, 0);
    assert.ok(rejected.stderr.includes("pcm_s64be"), rejected.stderr);
    await assert.rejects(statFusePath(fs, "/out.mkv"), { code: "ENOENT" });

    const accepted = await run([...args, "-c:a", "pcm_s16le", "-f", "matroska", "/out.mkv"]);
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    const output = await readFuseFile(fs, "/out.mkv");
    assert.ok(Buffer.from(output).includes(Buffer.from("A_PCM/INT/LIT")));
    const decoded = await run(["-v", "error", "-y", "-i", "/out.mkv", "-c:a", "pcm_s16le", "-f", "s16le", "/out.raw"]);
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), input);

    const overwrite = await run([...args, "-c:a", "pcm_s64be", "-f", "matroska", "/out.mkv"]);
    assert.notEqual(overwrite.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/out.mkv"), output);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally {
    await fs.destroy();
  }
});
