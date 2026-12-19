import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe WASM 5.1.4: grayscale 4x4 followed by RGBA 8x8.
const bytes = Buffer.from("000001000200040400000100080049000000260000000808000001002000670000006f00000089504e470d0a1a0a0000000d49484452000000040000000408000000008c9ac1a20000001049444154789c63308f695cc6804a0000424006e932e58c100000000049454e44ae42608289504e470d0a1a0a0000000d4948445200000008000000080806000000c40fbe8b0000002e49444154789c63308f695c76fa83a8557ccbca739f256c93dad75cfc26ed90dab5feca4f39e78cde4d0c234301002cc484815cf7fbe00000000049454e44ae426082", "hex");

it("reports per-entry PNG formats through automatic, explicit and selected ICO probing", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.ico", bytes);
    for (const options of [[], ["-f", "ico"], ["-select_streams", "v:1"]]) {
      const args = ["-v", "error", ...options, "-show_entries", "stream=index,codec_name,width,height,pix_fmt:packet=stream_index,pts,pts_time,dts,dts_time,duration,duration_time", "-of", "json", "/in.ico"];
      const streams = [
        { index: 0, codec_name: "png", width: 4, height: 4, pix_fmt: "gray" },
        { index: 1, codec_name: "png", width: 8, height: 8, pix_fmt: "rgba" }
      ];
      const selected = options[0] === "-select_streams" ? streams.slice(1) : streams;
      const expected = { programs: [], stream_groups: [], streams: selected,
        packets: selected.map(({ index }) => ({ stream_index: index })) };
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      expect(JSON.parse(stdout)).toEqual(expected);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
    }
  } finally { await fs.destroy(); }
});
