import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { vplayerAst } from "@poe-code/mp4-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/vplayer-metadata.json" with { type: "json" };

// Recorded FFprobe 7.0.2: cue extents do not declare duration or frame count.
for (const forced of [false, true]) {
  it(`omits undeclared VPlayer metadata while retaining observed packets, forced=${forced}`, async () => {
    const bytes = new TextEncoder().encode(fixture.input);
    const probe = vplayerAst().probe(bytes, { showPackets: true });
    const stream = probe.streams[0]!;
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.txt", bytes);
      for (const packets of [false, true]) {
        const args = ["-v", "error", ...(forced ? ["-f", "vplayer"] : []), "-count_packets",
          "-show_entries", "stream=index,codec_name,codec_type,time_base,start_pts,start_time,duration_ts,duration,nb_frames,nb_read_packets:format=format_name,start_time,duration" +
            (packets ? ":packet=codec_type,stream_index,pts,pts_time,duration,duration_time,size" : ""),
          "-of", "json", "/in.txt"];
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: 1024, maxOutputBytes: 4096, maxCpuMs: 1000
        } }).execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        // Clock units and the final empty packet are separate adapter issues.
        // Preserve available identity/timing and count the packets actually retained.
        const expected = { ...fixture.expected, streams: [{ ...fixture.expected.streams[0],
          codec_name: stream.codec_name, time_base: stream.time_base, start_pts: stream.start_pts,
          nb_read_packets: String(probe.packets!.length)
        }], ...(packets ? { packets: probe.packets!.map(({ codec_type, stream_index, pts, pts_time, duration, duration_time, size }) =>
          ({ codec_type, stream_index, pts, pts_time, duration, duration_time, size })) } : {}) };
        expect(JSON.parse(stdout)).toEqual(expected);
        expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
      }
    } finally { await fs.destroy(); }
  });
}
