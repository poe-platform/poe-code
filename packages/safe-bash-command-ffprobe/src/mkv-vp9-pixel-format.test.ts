import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 5.1.4 output, independently checked against VP9 color_config().
for (const [name, pix_fmt, width, height, count] of [
  ["dash-vp9-profile2-10", "yuv420p10le", 32, 24, 1],
  ["dash-vp9-profile3-12", "yuv444p12le", 32, 24, 1],
  ["dash-vp9", "yuv420p", 64, 48, 16]
] as const) {
  it(`projects frame pixel formats for ${name}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/mp4-ast/${name}.webm`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.webm", bytes);
    const args = ["-v", "error", "-select_streams", "v", "-show_entries",
      "frame=pix_fmt,width,height", "-of", "json", "/in.webm"];
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxMemoryBytes: 4194304, maxInputBytes: bytes.length,
      maxOutputBytes: 8192, maxCpuMs: 1000, maxFrames: count
    } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    const expected = { frames: Array.from({ length: count }, () => ({ pix_fmt, width, height })) };
    expect(JSON.parse(stdout)).toEqual(expected);
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
  });
}
