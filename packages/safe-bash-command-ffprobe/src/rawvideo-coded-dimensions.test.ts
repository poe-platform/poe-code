import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 5.1.4 WASM output: three complete frames, optionally followed
// by five bytes. Odd YUV420P chroma planes do not round up the coded dimensions.
for (const [pixelFormat, height, frameSize] of [["rgb24", 2, 18], ["yuv420p", 3, 17]] as const) {
  for (const tail of [0, 5]) {
    it.each(["/in.raw", "pipe:0", "-"])(`reports ${pixelFormat} coded dimensions with ${tail} trailing bytes from %s`, async input => {
      const bytes = Uint8Array.from({ length: frameSize * 3 + tail }, (_, index) => (index * 53 + 7) % 256);
      const fs = createMemoryFuseFileSystem();
      if (input === "/in.raw") await writeFuseFile(fs, input, bytes);
      const args = ["-v", "error", "-f", "rawvideo", "-video_size", `3x${height}`,
        "-pixel_format", pixelFormat, "-framerate", "5", "-show_entries",
        "stream=codec_name,pix_fmt,width,height,coded_width,coded_height", "-of", "json", input];
      let stdout = "", stderr = "";
      try {
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: (async function* () {
            if (input !== "/in.raw") for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
          })(),
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        expect(JSON.parse(stdout)).toEqual({
          programs: [], stream_groups: [],
          streams: [{ codec_name: "rawvideo", pix_fmt: pixelFormat, width: 3, height,
            coded_width: 3, coded_height: height }]
        });
      } finally {
        await fs.destroy();
      }
    });
  }
}

it.each([
  ["coded_width", { coded_width: 3 }],
  ["coded_height", { coded_height: 2 }],
  ["width,height", { width: 3, height: 2 }]
])("filters rawvideo stream fields to %s in synchronous probes", (fields, stream) => {
  const output = evalSyncFfprobe(new Uint8Array(18), ["-f", "rawvideo", "-video_size", "3x2",
    "-pixel_format", "rgb24", "-show_entries", `stream=${fields}`, "-of", "json", "-"]);
  expect(JSON.parse(output!)).toEqual({ programs: [], stream_groups: [], streams: [stream] });
});
