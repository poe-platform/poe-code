import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Compact recorded FFprobe 5.1.4 rows: both files contain 51 audio frames.
for (const [name, channels, channel_layout] of [["mono", 1, "mono"], ["surround", 6, "5.1"]] as const) {
  it(`projects mapped ${name} Opus layouts through async and sync FFprobe`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/mp4-ast/opus-padding-${name}.webm`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.webm", bytes);
    const args = ["-v", "error", "-select_streams", "a", "-show_entries",
      "frame=sample_fmt,channels,channel_layout", "-of", "json", "/input.webm"];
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
    const expected = { frames: Array.from({ length: 51 }, () => ({ sample_fmt: "fltp", channels, channel_layout })) };
    expect(JSON.parse(output)).toEqual(expected);
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
  });
}
