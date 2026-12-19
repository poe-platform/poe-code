import { writeFuseFile, readFuseFile } from '@poe-platform/safe-fs/core';
import { Shell, standardCommands, createMemoryFuseFileSystem } from "@poe-platform/safe-bash";
import assert from "node:assert/strict";
import { createFfprobeCommand, ffprobeCommands } from "@poe-platform/safe-bash/commands/ffprobe";
import { commandRuntimeIdentity } from "@poe-platform/safe-bash/contracts";
import { createFfmpegCommands, ffmpegCommands } from "@poe-platform/safe-bash/commands/ffmpeg";

export async function verifyFfmpeg() {
  for (const command of createFfmpegCommands()) {
    if (command.runtimeIdentity !== commandRuntimeIdentity) throw new Error("Media command contract identity diverged");
  }
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(standardCommands()).use(ffmpegCommands());
  try {
    const reason = Object.assign(new Error("memory admission refused"), { name: "BudgetExceededError" });
    let reservations = 0, writes = 0;
    await assert.rejects(createFfprobeCommand().execute({
      command: "ffprobe", args: ["-f", "rawvideo", "-video_size", "2x2", "-pixel_format", "rgb24",
        "-show_entries", "frame=pts:stream=time_base", "-of", "json", "-"],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () { yield new Uint8Array(12).fill(42); })(),
      stdout: { async write() { writes++; } }, stderr: { async write() { writes++; } },
      memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); reservations++; throw reason; } },
    }), error => error === reason);
    assert.equal(reservations, 1);
    assert.equal(writes, 0);
    const generated = await shell.exec("ffmpeg -f lavfi -i color=c=red:s=16x16:r=2:d=1 -an /clip.mp4");
    if (generated.exitCode !== 0) throw new Error(generated.stderr);
    shell.use(ffprobeCommands({ replace: true }));
    await writeFuseFile(fs, "/probe.sh", new TextEncoder().encode("cat /clip.mp4 | ffprobe -v quiet -show_streams -show_format -of json pipe:0"));
    const result = await shell.exec("sh /probe.sh");
    if (result.exitCode !== 0) throw new Error(result.stderr);
    const probe = JSON.parse(result.stdout);
    if (probe.streams[0].width !== 16 || probe.streams[0].height !== 16) throw new Error("Packed media probe failed");
    const extracted = await shell.exec("ffmpeg -i /clip.mp4 -frames:v 1 /frame.png");
    if (extracted.exitCode !== 0) throw new Error(extracted.stderr);
    if ((await readFuseFile(fs, "/frame.png"))[0] !== 137) throw new Error("Packed PNG encoder failed");
    const audio = await shell.exec("ffmpeg -f lavfi -i sine=frequency=440:sample_rate=8000:duration=0.01 /audio.wav");
    if (audio.exitCode !== 0) throw new Error(audio.stderr);
    const audioResult = await shell.exec("ffprobe -v quiet -select_streams a:0 -show_streams -show_format -of json -i /audio.wav");
    if (audioResult.exitCode !== 0) throw new Error(audioResult.stderr);
    const audioProbe = JSON.parse(audioResult.stdout);
    if (audioProbe.streams.length !== 1 || audioProbe.streams[0].codec_type !== "audio" || Number(audioProbe.streams[0].sample_rate) !== 8000) throw new Error("Shared audio/media ffprobe surface failed");
    let collision = false;
    try { ffmpegCommands().setup({ commands: shell.commands }); } catch { collision = true; }
    if (!collision) throw new Error("Duplicate media registration was accepted");
    shell.use(ffmpegCommands({ replace: true, limits: { maxInputBytes: 1 } }));
    if ((await shell.exec("ffprobe /clip.mp4")).exitCode === 0) throw new Error("Media input budget was not enforced");
  } finally { await shell.dispose(); await fs.destroy(); }
}
