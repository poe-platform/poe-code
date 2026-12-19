import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe WASM 5.1.4: 32-bit DIB 4x4 followed by RGBA PNG 8x8.
const bytes = Buffer.from("000001000200040400000100200078000000260000000808000001002000670000009e00000028000000040000000800000001002000000000004000000000000000000000000000000000000000375c81a6cbf0153a5f84a9cef3183d62375c81a6cbf0153a5f84a9cef3183d62375c81a6cbf0153a5f84a9cef3183d62375c81a6cbf0153a5f84a9cef3183d620000000000000000000000000000000089504e470d0a1a0a0000000d4948445200000008000000080806000000c40fbe8b0000002e49444154789c63308f695c76fa83a8557ccbca739f256c93dad75cfc26ed90dab5feca4f39e78cde4d0c234301002cc484815cf7fbe00000000049454e44ae426082", "hex");

it("reports reconstructed BMP sizes through automatic, explicit and selected ICO probing", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.ico", bytes);
    for (const options of [[], ["-f", "ico"], ["-select_streams", "v:0"], ["-select_streams", "v:1"]]) {
      const args = ["-v", "error", ...options, "-show_entries", "packet=stream_index,size,pos", "-of", "json", "/in.ico"];
      const packets = [{ stream_index: 0, size: "134" }, { stream_index: 1, size: "103", pos: "158" }];
      const expected = { packets: options[0] === "-select_streams"
        ? packets.filter(packet => `v:${packet.stream_index}` === options[1]) : packets };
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
