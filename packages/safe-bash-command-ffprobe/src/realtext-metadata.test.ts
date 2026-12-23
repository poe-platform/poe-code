import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/realtext-metadata.json" with { type: "json" };

// Recorded FFprobe 7.0.2: cue extents do not declare RealText duration or frame count.
for (const forced of [false, true]) {
  it(`preserves observed RealText timing without declaring stream or format statistics, forced=${forced}`, async () => {
    const bytes = new TextEncoder().encode(fixture.input);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.rt", bytes);
      for (const packets of [false, true]) {
        const args = ["-v", "error", ...(forced ? ["-f", "realtext"] : []), "-count_packets",
          "-show_entries", "stream=index,codec_name,codec_type,time_base,start_pts,start_time,duration_ts,duration,nb_frames,nb_read_packets:format=format_name,start_time,duration" +
            (packets ? ":packet=codec_type,stream_index,pts,pts_time,duration,duration_time,size" : ""),
          "-of", "json", "/in.rt"];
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
        // The AST adapter retains its existing text codec identity.
        const expected = { ...fixture.streams, streams: fixture.streams.streams.map(stream => ({ ...stream, codec_name: "text" })),
          ...(packets ? { packets: fixture.packets } : {}) };
        expect(JSON.parse(stdout)).toEqual(expected);
        expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
      }
    } finally { await fs.destroy(); }
  });
}
