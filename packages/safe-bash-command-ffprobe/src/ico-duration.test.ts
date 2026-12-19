import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe WASM 5.1.4: 4x4 DIB and 8x8 PNG images have no duration,
// bit rate or declared frame count. File size and total stream count remain.
const bytes = Buffer.from("000001000200040400000100200078000000260000000808000001002000670000009e00000028000000040000000800000001002000000000004000000000000000000000000000000000000000375c81a6cbf0153a5f84a9cef3183d62375c81a6cbf0153a5f84a9cef3183d62375c81a6cbf0153a5f84a9cef3183d62375c81a6cbf0153a5f84a9cef3183d620000000000000000000000000000000089504e470d0a1a0a0000000d4948445200000008000000080806000000c40fbe8b0000002e49444154789c63308f695c76fa83a8557ccbca739f256c93dad75cfc26ed90dab5feca4f39e78cde4d0c234301002cc484815cf7fbe00000000049454e44ae426082", "hex");

it("omits inferred ICO timing for automatic, explicit and selected streams while retaining requested counts", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.ico", bytes);
    for (const options of [[], ["-f", "ico"], ["-select_streams", "v:1", "-count_packets", "-count_frames"]]) {
      const selected = options[0] === "-select_streams";
      const args = ["-v", "error", ...options, "-show_entries",
        "stream=index,width,height,duration,duration_ts,bit_rate,nb_frames,nb_read_frames,nb_read_packets:format=duration,bit_rate,size,nb_streams",
        "-of", "json", "/in.ico"];
      const expected = {
        programs: [], stream_groups: [],
        streams: selected ? [{ index: 1, width: 8, height: 8, nb_read_frames: "1", nb_read_packets: "1" }]
          : [{ index: 0, width: 4, height: 4 }, { index: 1, width: 8, height: 8 }],
        format: { nb_streams: 2, size: "261" }
      };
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
