import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/gif-format-bitrate.json" with { type: "json" };

// Recorded FFprobe 7.0.2: 1306 bytes over 12 centiseconds is 87066 bits/s.
it("preserves truncated GIF container bitrate through both FFprobe APIs", async () => {
  const bytes = Buffer.from(fixture.hex, "hex");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/clip.gif", bytes);
    const args = ["-v", "error", "-f", "gif", "-show_entries",
      "format=duration,bit_rate,start_time,probe_score,size", "-of", "json", "/clip.gif"];
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: 2048, maxOutputBytes: 1024, maxMemoryBytes: 8388608, maxCpuMs: 1000, maxFrames: 4
    } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual({ format: fixture.format });
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual({ format: fixture.format });
  } finally { await fs.destroy(); }
});
