import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// IRCAM has no sample count; SPHERE declares it in its header.
for (const format of ["ircam", "nistsphere"]) for (const channels of [1, 2]) {
  for (const pipe of [true, false]) {
    it(`${format} PCM16 duration, ${channels} channels, pipe=${pipe}`, async () => {
      const bytes = Buffer.alloc(1024 + 200 * channels * 2);
      if (format === "ircam") {
        bytes.writeUInt32LE(0x0001a364, 0);
        bytes.writeFloatLE(8000, 4);
        bytes.writeUInt32LE(channels, 8);
        bytes.writeUInt32LE(2, 12);
      } else {
        bytes.write(`NIST_1A\n   1024\nchannel_count -i ${channels}\nsample_rate -i 8000\nsample_n_bytes -i 2\nsample_byte_format -s2 01\nsample_coding -s3 pcm\nsample_count -i 200\nend_head\n`);
      }
      const args = ["-v", "error", "-f", format, "-show_entries",
        "stream=duration,duration_ts:format=duration", "-of", "json", pipe ? "pipe:0" : "/in.audio"];
      const fs = createMemoryFuseFileSystem();
      try {
        if (!pipe) await writeFuseFile(fs, "/in.audio", bytes);
        let stdout = "", stderr = "", consumed = 0;
        const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length } }).execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: (async function* () {
            if (pipe) for (let offset = 0; offset < bytes.length; offset += 257) {
              const chunk = bytes.subarray(offset, offset + 257);
              consumed += chunk.length;
              yield chunk;
            }
          })(),
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result, stderr).toEqual({ exitCode: 0 });
        expect(stderr).toBe("");
        const unknown = format === "ircam" && pipe;
        const expected = { programs: [], stream_groups: [],
          streams: [unknown ? {} : { duration_ts: 200, duration: "0.025000" }],
          format: unknown ? {} : { duration: "0.025000" } };
        expect(JSON.parse(stdout)).toEqual(expected);
        expect(consumed).toBe(pipe ? bytes.length : 0);
        expect(JSON.parse(evalSyncFfprobe(pipe ? bytes : undefined, args, () => bytes)!)).toEqual(expected);
      } finally { await fs.destroy(); }
    });
  }
}
