import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// FFmpeg n7.0.2 pcmdec.c/pcm.c: Asterisk SLN is mono PCM16LE at 8 kHz,
// with 512-sample packets. Pipe input has no seekable size or duration.
for (const samples of [37, 4096, 4113]) {
  for (const input of ["extension", "forced", "pipe"]) {
    it(`probes ${samples} SLN samples through ${input}`, async () => {
      const bytes = new Uint8Array(samples * 2);
      const fs = createMemoryFuseFileSystem();
      const filename = input === "extension" ? "/in.sln" : input === "forced" ? "/input" : "pipe:0";
      if (input !== "pipe") await writeFuseFile(fs, filename, bytes);
      let stdout = "", stderr = "";
      const context: CommandContext = {
        command: "ffprobe", ...createCommandArguments([
          "-v", "error", ...(input === "extension" ? [] : ["-f", "sln"]),
          "-show_streams", "-show_format", "-show_packets", "-show_frames",
          "-count_packets", "-count_frames", "-of", "json", filename
        ]), cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          for (let start = 0; start < bytes.length; start += 113) yield bytes.subarray(start, start + 113);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      };
      const result = await createFfprobeCommand().execute(context);
      expect(result.exitCode, stderr).toBe(0);
      const probe = JSON.parse(stdout);
      const count = Math.ceil(samples / 512);
      expect(probe.streams).toMatchObject([{
        codec_name: "pcm_s16le", sample_fmt: "s16", sample_rate: "8000", channels: 1,
        time_base: "1/8000", bits_per_sample: 16, codec_tag: "0x0000",
        nb_read_packets: String(count), nb_read_frames: String(count)
      }]);
      expect(probe.format).toMatchObject({ format_name: "sln", format_long_name: "Asterisk raw pcm", bit_rate: "128000" });
      expect(probe.format.size).toBe(input === "pipe" ? undefined : String(bytes.length));
      expect(probe.streams[0].duration_ts).toBe(input === "pipe" ? undefined : samples);
      const records = probe.packets_and_frames;
      const expected = Array.from({ length: count }, (_, index) => {
        const start = index * 512;
        return [start, Math.min(512, samples - start), String(start * 2)] as const;
      });
      expect(records.filter((record: { type: string }) => record.type === "packet")
        .map((packet: { pts: number; duration: number; pos: string; size: string }) =>
          [packet.pts, packet.duration, packet.pos, packet.size]))
        .toEqual(expected.map(([start, duration, pos]) => [start, duration, pos, String(duration * 2)]));
      expect(records.filter((record: { type: string }) => record.type === "frame")
        .map((frame: { pts: number; nb_samples: number; pkt_pos: string }) => [frame.pts, frame.nb_samples, frame.pkt_pos]))
        .toEqual(expected);
    });
  }
}
