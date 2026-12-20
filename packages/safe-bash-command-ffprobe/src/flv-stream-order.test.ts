import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Compact recorded FFprobe 5.1.4 projections for the audio-first MP3/FLV1 fixture.
for (const { args, expected } of [
  { args: ["-show_entries", "stream=index,codec_type,codec_name"], expected: { streams: [
    { index: 0, codec_type: "audio", codec_name: "mp3" },
    { index: 1, codec_type: "video", codec_name: "flv1" }
  ] } },
  { args: ["-select_streams", "a", "-show_entries", "packet=stream_index"],
    expected: { packets: Array.from({ length: 78 }, () => ({ stream_index: 0 })) } },
  { args: ["-select_streams", "a", "-count_frames", "-count_packets", "-show_entries", "stream=index,nb_read_frames,nb_read_packets"],
    expected: { streams: [{ index: 0, nb_read_frames: "78", nb_read_packets: "78" }] } }
]) {
  it(`preserves FLV discovery order for ${args.join(" ")}`, async () => {
    const bytes = readFileSync(new URL("./fixtures/mp4-ast/mp3.flv", import.meta.url));
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      await writeFuseFile(fs, "/in.flv", bytes);
      const result = await createFfprobeCommand({ limits: {
        maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments(["-v", "error", ...args, "-of", "json", "/in.flv"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      expect(JSON.parse(output)).toMatchObject(expected);
    } finally { await fs.destroy(); }
  });
}
