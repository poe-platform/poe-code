import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// PCM16 at 8000 Hz. FFprobe leaves both container start times unspecified.
for (const format of ["ircam", "nistsphere"]) for (const channels of [1, 2]) {
  const bytes = Buffer.alloc(1024 + 200 * channels * 2);
  if (format === "ircam") {
    bytes.writeUInt32LE(0x0001a364, 0);
    bytes.writeFloatLE(8000, 4);
    bytes.writeUInt32LE(channels, 8);
    bytes.writeUInt32LE(2, 12);
  } else {
    bytes.write(`NIST_1A\n   1024\nsample_count -i 200\nsample_rate -i 8000\nchannel_count -i ${channels}\nsample_n_bytes -i 2\nsample_byte_format -s2 01\nsample_coding -s3 pcm\nend_head\n`);
  }
  for (const stdin of [false, true]) for (const entries of ["format=start_time", "format=start_time,duration"]) {
    it(`omits ${format} format start time: ${channels} channels, stdin=${stdin}, ${entries}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const filename = stdin ? "pipe:0" : `/in.${format}`;
      if (!stdin) await writeFuseFile(fs, filename, bytes);
      const args = ["-v", "error", "-f", format, "-show_entries", entries, "-of", "json", filename];
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {
          if (stdin) for (let offset = 0; offset < bytes.length; offset += 257) yield bytes.subarray(offset, offset + 257);
        })(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      const probe = JSON.parse(output);
      expect(probe.format).not.toHaveProperty("start_time");
      if (entries === "format=start_time") expect(probe).toEqual({ format: {} });
      if (!stdin && entries.includes("duration")) expect(probe).toEqual({ format: { duration: "0.025000" } });
      if (!stdin) expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(probe);
    });
  }
}
