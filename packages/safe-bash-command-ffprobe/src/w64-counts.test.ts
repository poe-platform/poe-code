import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded PCM16 stereo, 8 kHz Wave64: FFprobe 5.1.4 reads one packet/frame.
const native = Buffer.from("726966662e91cf11a5d628db04c10000a80000000000000077617665f3acd3118cd100c04f8edb8a666d7420f3acd3118cd100c04f8edb8a280000000000000001000200401f0000007d00000400100064617461f3acd3118cd100c04f8edb8a58000000000000000080ff7fc7cfa05bffff0000010000010080ff7fc7cfa05bffff0000010000010080ff7fc7cfa05bffff0000010000010080ff7fc7cfa05bffff000001000001", "hex");

for (const samples of [16, 1024]) {
  for (const target of ["/input.w64", "pipe:0"]) {
    for (const format of [[], ["-f", "w64"]]) {
      for (const flags of [
        [], ["-count_packets"], ["-count_frames"], ["-count_packets", "-count_frames"],
        ["-show_packets"], ["-show_frames"]
      ]) it(`counts ${samples} Wave64 samples from ${target} ${[...format, ...flags].join(" ")}`, async () => {
        const bytes = Buffer.alloc(104 + samples * 4);
        bytes.set(native);
        bytes.writeBigUInt64LE(BigInt(bytes.length), 16);
        bytes.writeBigUInt64LE(BigInt(bytes.length - 80), 96);
        // FFmpeg 7's WAV packet grid rounds 8000 / 10 down to 512 samples.
        const count = String(Math.ceil(samples / 512));
        const counts = {
          ...(flags.includes("-count_packets") || flags.includes("-show_packets") ? { nb_read_packets: count } : {}),
          ...(flags.includes("-count_frames") || flags.includes("-show_frames") ? { nb_read_frames: count } : {})
        };
        const args = ["-v", "error", ...format, ...flags, "-show_entries",
          "stream=nb_read_packets,nb_read_frames", "-of", "json", target];
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.w64", bytes);
        let output = "", diagnostic = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, diagnostic).toBe(0);
        for (const value of [output, evalSyncFfprobe(target === "pipe:0" ? bytes : undefined, args, () => bytes)!]) {
          const probe = JSON.parse(value);
          expect(probe.streams).toEqual([counts]);
          if (flags.includes("-show_packets")) expect(probe.packets).toHaveLength(Number(count));
          else expect(probe).not.toHaveProperty("packets");
          if (flags.includes("-show_frames")) expect(probe.frames).toHaveLength(Number(count));
          else expect(probe).not.toHaveProperty("frames");
        }
      });
    }
  }
}

it("counts a large Wave64 file using only header reads within a fixed memory budget", async () => {
  const bytes = Buffer.from(native.subarray(0, 104)), size = 512 * 1024 * 1024 + 104;
  bytes.writeBigUInt64LE(BigInt(size), 16);
  bytes.writeBigUInt64LE(BigInt(size - 80), 96);
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/input.w64", bytes);
  const fs = new Proxy(base, { get(target, key) {
    if (key === "getattr") return async (...args: Parameters<typeof base.getattr>) =>
      ({ ...await target.getattr(...args), size: BigInt(size) });
    if (key === "read") return async (...args: Parameters<typeof base.read>) => {
      const offset = Number(args[2]), length = args[3];
      expect(offset + length).toBeLessThanOrEqual(bytes.length);
      return bytes.subarray(offset, offset + length);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand({ limits: { maxInputBytes: size, maxMemoryBytes: 65536 } }).execute({
    command: "ffprobe", ...createCommandArguments(["-v", "error", "-f", "w64", "-count_packets", "-count_frames",
      "-show_entries", "stream=nb_read_packets,nb_read_frames", "-of", "json", "/input.w64"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  expect(JSON.parse(output)).toEqual({ programs: [], stream_groups: [],
    streams: [{ nb_read_packets: "262144", nb_read_frames: "262144" }] });
});
