import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// FFmpeg n7.0.2 prints both frame-rate fractions for audio streams.
for (const [fixture, format] of [
  ["cbr.mp3", "mp3"], ["vbr.mp3", "mp3"], ["tone.flac", "flac"], ["tone.ogg", "ogg"]
] as const) for (const explicit of [false, true]) for (const input of ["file", "stdin"]) {
  it(`reports zero audio frame rates for ${fixture}, ${input}, explicit=${explicit}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/safe-bash-command-audio/${fixture}`, import.meta.url));
    const filename = input === "file" ? `/input.${format}` : "pipe:0";
    const args = ["-v", "error", ...(explicit ? ["-f", format] : []),
      "-show_streams", "-show_format", "-of", "json", filename];
    const fs = createMemoryFuseFileSystem();
    try {
      if (input === "file") await writeFuseFile(fs, filename, bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (input === "stdin") for (let offset = 0; offset < bytes.length; offset += 97) yield bytes.subarray(offset, offset + 97);
        } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      for (const text of [output, evalSyncFfprobe(input === "stdin" ? bytes : undefined, args, () => bytes)!]) {
        expect(JSON.parse(text).streams[0]).toMatchObject({
          codec_type: "audio", r_frame_rate: "0/0", avg_frame_rate: "0/0"
        });
      }
    } finally { await fs.destroy(); }
  });
}
