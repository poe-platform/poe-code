import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { nistSphereAst } from "@poe-code/mp4-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

for (const resident of [false, true]) for (const explicit of [false, true]) {
  for (const [frames, channels, headerSize, order, count] of [
    [17, 1, 1024, "01", undefined], [17, 2, 1024, "10", undefined],
    [513, 2, 2048, "01", undefined], [1025, 1, 2048, "10", undefined],
    [2049, 2, 1024, "01", undefined], [17, 1, 1024, "01", 9],
    [17, 1, 1024, "01", 100], [17, 1, 1024, "01", 0]
  ] as const) {
    it(`probes ${frames} frames, ${channels} channels, header ${headerSize}, count ${count}, resident=${resident}, explicit=${explicit}`, async () => {
      const bytes = Buffer.alloc(headerSize + frames * channels * 2);
      bytes.write(`NIST_1A\n${String(headerSize).padStart(7)}\nchannel_count -i ${channels}\nsample_rate -i 16000\nsample_n_bytes -i 2\nsample_byte_format -s2 ${order}\nsample_coding -s3 pcm\n${count === undefined ? "" : `sample_count -i ${count}\n`}end_head\n`);
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in.sph", bytes);
        const read = fs.read.bind(fs);
        const spans: number[] = [];
        vi.spyOn(fs, "read").mockImplementation(async (...args) => {
          const chunk = await read(...args);
          spans.push(Number(args[2]) + chunk.length);
          return chunk;
        });
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({
          ...(resident ? { asts: [nistSphereAst()] } : {}),
          limits: { maxInputBytes: bytes.length, maxMemoryBytes: 65536 }
        }).execute({
          command: "ffprobe", ...createCommandArguments(["-v", "error",
            ...explicit ? ["-f", "nistsphere"] : [], "-show_entries",
            "stream=codec_name,sample_rate,channels,duration_ts,bits_per_sample", "-of", "json", "/in.sph"]),
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () {})(),
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result, stderr).toEqual({ exitCode: 0 });
        expect(JSON.parse(stdout)).toEqual({ programs: [], stream_groups: [], streams: [{
          codec_name: order === "01" ? "pcm_s16le" : "pcm_s16be", sample_rate: "16000",
          channels, bits_per_sample: 16, duration_ts: count ?? frames
        }] });
        if (!resident) expect(spans.every(end => end <= headerSize), JSON.stringify(spans)).toBe(true);
      } finally { await fs.destroy(); }
    });
  }
}
