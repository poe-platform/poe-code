import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// FFmpeg 7.0.2: 0.12 seconds of 32x32 video and 48 kHz mono audio.
for (const [name, codecs] of [
  ["wmv.asf", ["wmv2", "wmav2"]],
  ["mpeg.mxf", ["mpeg2video", "pcm_s16le"]],
  ["avc.nut", ["h264", "aac"]]
] as const) {
  for (const stdin of [false, true]) it(`probes ${name} through the default command (stdin=${stdin})`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/probe-containers/${name}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-v", "error", "-show_entries",
        "format=format_name:stream=codec_name,width,height,sample_rate,channels", "-of", "json", stdin ? "-" : "/input"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual({ programs: [], stream_groups: [], format: { format_name: name.split(".")[1] }, streams: [
      { codec_name: codecs[0], width: 32, height: 32 },
      { codec_name: codecs[1], sample_rate: "48000", channels: 1 }
    ] });
    expect(await readFuseFile(fs, "/input")).toEqual(new Uint8Array(bytes));
  });
}
