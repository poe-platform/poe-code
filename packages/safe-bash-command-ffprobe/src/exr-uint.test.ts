import { describe, expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded 4x2 UINT RGB EXR; FFprobe WASM 5.1.4 reports rgb48le.
const bytes = Buffer.from("762f3101020000006368616e6e656c730063686c697374003700000042000000000000000000010000000100000047000000000000000000010000000100000052000000000000000000010000000100000000636f6d7072657373696f6e00636f6d7072657373696f6e0001000000006461746157696e646f7700626f783269001000000000000000000000000300000001000000646973706c617957696e646f7700626f7832690010000000000000000000000003000000010000006c696e654f72646572006c696e654f72646572000100000000706978656c417370656374526174696f00666c6f617400040000000000803f73637265656e57696e646f7743656e746572007632660008000000000000000000000073637265656e57696e646f77576964746800666c6f617400040000000000803f004901000000000000810100000000000000000000300000000000000000000100000002000000030000000400000005000000060000000700000008000000090000000a0000000b0001000000300000000000000000000100000002000000030000000400000005000000060000000700000008000000090000000a0000000b00", "hex");
const args = ["-v", "error", "-show_entries", "stream=width,height,pix_fmt:frame=pix_fmt", "-of", "json", "/in.exr"];
const expected = {
  programs: [], stream_groups: [],
  streams: [{ width: 4, height: 2, pix_fmt: "rgb48le" }],
  frames: [{ pix_fmt: "rgb48le" }]
};

describe("UINT EXR probe", () => {
  it("reports integer pixel formats through the asynchronous command", async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.exr", bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      expect(JSON.parse(output)).toEqual(expected);
    } finally {
      await fs.destroy();
    }
  });

  it("reports integer pixel formats through the synchronous probe", () => {
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
  });
});
