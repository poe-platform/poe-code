import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Compact recorded FFprobe 5.1.4 rows, without invoking a reference executable.
for (const [name, count, sample_fmt] of [
  ["aac-lc.flv", 88, "fltp"], ["mp3.flv", 78, "fltp"],
  ["g711-alaw.flv", 1, "s16"], ["g711-mulaw.flv", 1, "s16"]
] as const) {
  it(`projects the mono layout on all ${name} frames through async and sync FFprobe`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/mp4-ast/${name}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.flv", bytes);
    const args = ["-v", "error", "-select_streams", "a", "-show_entries",
      "frame=sample_fmt,channels,channel_layout", "-of", "json", "/in.flv"];
    const limits = { maxMemoryBytes: 8 * 1024 * 1024, maxInputBytes: bytes.length,
      maxOutputBytes: 65536, maxCpuMs: 1000 };
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand({ limits }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    const expected = { frames: Array.from({ length: count }, () => ({ sample_fmt, channels: 1, channel_layout: "mono" })) };
    expect(JSON.parse(output)).toEqual(expected);
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
  });
}
