import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Stream fields recorded with FFprobe WASM 5.1.4; stream_groups uses the modern schema.
for (const explicit of [false, true]) for (const order of ["01", "10"]) for (const channels of [1, 2]) {
  it(`probes SPHERE sample_sig_bits without sample_n_bytes: explicit=${explicit}, order=${order}, channels=${channels}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = Buffer.alloc(1024 + 17 * channels * 2);
    bytes.fill(32, 0, 1024);
    bytes.write(`NIST_1A\n   1024\nchannel_count -i ${channels}\nsample_rate -i 16000\nsample_count -i 17\nsample_sig_bits -i 16\nsample_byte_format -s2 ${order}\nsample_coding -s3 pcm\nend_head\n`);
    await writeFuseFile(fs, "/in.sph", bytes);
    const read = fs.read.bind(fs);
    vi.spyOn(fs, "read").mockImplementation(async (...params) => {
      const chunk = await read(...params);
      expect(Number(params[2]) + chunk.length).toBeLessThanOrEqual(1024);
      return chunk;
    });
    let stdout = "", stderr = "";
    try {
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: bytes.length, maxOutputBytes: 16384, maxMemoryBytes: 8388608, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments(["-v", "error", ...explicit ? ["-f", "nistsphere"] : [],
          "-show_entries", "stream=codec_name,sample_rate,channels,duration_ts,bits_per_sample", "-of", "json", "/in.sph"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      expect(JSON.parse(stdout)).toEqual({ programs: [], stream_groups: [], streams: [{
        codec_name: order === "01" ? "pcm_s16le" : "pcm_s16be",
        sample_rate: "16000", channels, bits_per_sample: 16, duration_ts: 17
      }] });
    } finally { await fs.destroy(); }
  });
}
