import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Recorded @ffmpeg/core 0.12.10 results for the AU four-byte 7262 tag.
for (const target of ["/in.au", "pipe:0"]) {
  for (const format of [[], ["-f", "au"]]) {
    it(`probes two-bit AU G.726 from ${target} with ${format.length ? "explicit" : "automatic"} format`, async () => {
      const bytes = Buffer.from("2e736e6400000018000000083732363200001f40000000010001020304050607", "hex");
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.au", bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand({ limits: {
        maxMemoryBytes: 1048576, maxInputBytes: bytes.length, maxCpuMs: 1000, maxOutputBytes: 2048
      } }).execute({
        command: "ffprobe", ...createCommandArguments(["-v", "error", ...format, "-show_entries",
          "stream=codec_name,codec_tag,codec_tag_string,bits_per_sample,bit_rate,channels,sample_rate,duration_ts,time_base,start_pts:packet=pos,size,pts,duration",
          "-of", "json", target]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (target === "pipe:0") for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
        } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      expect(JSON.parse(output)).toEqual({
        packets: [{ pts: 0, duration: 32, size: "8", pos: "24" }],
        programs: [], stream_groups: [],
        streams: [{ codec_name: "adpcm_g726le", codec_tag: "0x37323632", codec_tag_string: "2627",
          sample_rate: "8000", channels: 1, bits_per_sample: 0, bit_rate: "16000",
          time_base: "1/8000", start_pts: 0, duration_ts: 32 }]
      });
    });
  }
}
