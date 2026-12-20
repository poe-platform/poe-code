import { expect, it } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// FFprobe 7.0.2: container time rounds to microseconds; stream time uses samples.
for (const explicit of [false, true]) {
  it(`rounds WAV container duration independently of stream duration, forced=${explicit}`, async () => {
    const bytes = encodeWav({ sampleRate: 48000, channels: [new Float64Array(441)] });
    const args = ["-v", "error", ...(explicit ? ["-f", "wav"] : []), "-show_entries",
      "format=duration,size,bit_rate:stream=duration,duration_ts,bit_rate", "-of", "json", "/in.wav"];
    const expected = {
      programs: [], stream_groups: [],
      streams: [{ duration_ts: 441, duration: "0.009187", bit_rate: "768000" }],
      format: { duration: "0.009188", size: "926", bit_rate: "806269" }
    };
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(JSON.parse(output)).toEqual(expected);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
    } finally { await fs.destroy(); }
  });
}
