import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 5.1.4 WASM cases: three complete frames, optionally followed
// by five bytes, using the original byte pattern and seven-byte stdin chunks.
for (const [pixelFormat, height, frameSize] of [["rgb24", 2, 18], ["yuv420p", 3, 17]] as const) {
  for (const tail of [0, 5]) {
    it.each(["/in.raw", "pipe:0", "-"])(`reports ${pixelFormat} descriptor defaults with ${tail} trailing bytes from %s`, async input => {
      const bytes = Uint8Array.from({ length: frameSize * 3 + tail }, (_, index) => (index * 53 + 7) % 256);
      const fs = createMemoryFuseFileSystem();
      if (input === "/in.raw") await writeFuseFile(fs, input, bytes);
      const args = ["-v", "error", "-f", "rawvideo", "-video_size", `3x${height}`,
        "-pixel_format", pixelFormat, "-framerate", "5", "-show_entries",
        "stream=sample_aspect_ratio,display_aspect_ratio,level,refs,has_b_frames", "-of", "json", input];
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
          streams: [{ has_b_frames: 0, level: -99, refs: 1 }]
        });
      } finally {
        await fs.destroy();
      }
    });
  }
}

it.each([
  ["has_b_frames", { has_b_frames: 0 }],
  ["level", { level: -99 }],
  ["refs", { refs: 1 }],
  ["sample_aspect_ratio,display_aspect_ratio", {}]
])("filters rawvideo stream fields to %s in synchronous probes", (fields, stream) => {
  const output = evalSyncFfprobe(new Uint8Array(18), ["-f", "rawvideo", "-video_size", "3x2",
    "-pixel_format", "rgb24", "-show_entries", `stream=${fields}`, "-of", "json", "-"]);
  expect(JSON.parse(output!)).toEqual({ programs: [], stream_groups: [], streams: [stream] });
});
