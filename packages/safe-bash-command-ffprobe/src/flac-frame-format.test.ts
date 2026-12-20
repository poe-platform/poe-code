import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// One 37-sample verbatim frame, 8000 Hz. FFmpeg 7.0.2 reports packed s16/s32.
for (const bits of [16, 24]) for (const file of [true, false]) {
  it(`projects ${bits}-bit FLAC frame formats through ${file ? "file" : "stdin"}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/integer-${bits}.flac`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      if (file) await writeFuseFile(fs, "/in.flac", bytes);
      const result = await createFfprobeCommand({ limits: {
        maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 8192, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments([
          "-v", "error", "-show_entries",
          "frame=sample_fmt,nb_samples,channels,channel_layout",
          "-of", "json", file ? "/in.flac" : "-"
        ]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (!file) for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
        } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      const sample_fmt = bits === 16 ? "s16" : "s32", channels = bits === 16 ? 1 : 2;
      expect(JSON.parse(output)).toEqual({
        frames: [{ sample_fmt, nb_samples: 37, channels, channel_layout: channels === 1 ? "mono" : "stereo" }]
      });
    } finally { await fs.destroy(); }
  });
}
