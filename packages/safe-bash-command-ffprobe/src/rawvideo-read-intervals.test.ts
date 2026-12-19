import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

async function probe(pixelFormat: string, size: string, frameSize: number, rate: number, interval: string, entries: string, hash = false) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.raw", Uint8Array.from({ length: frameSize * 10 }, (_, i) => (i * 13 + 7) % 256));
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(["-v", "error", "-f", "rawvideo", "-video_size", size,
      "-pixel_format", pixelFormat, "-framerate", String(rate), "-read_intervals", interval,
      "-show_entries", entries, ...(hash ? ["-show_data_hash", "sha256"] : []), "-of", "json", "/in.raw"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  return JSON.parse(stdout);
}

// Recorded FFprobe WASM results: nearest stream tick, with half ticks rounded away from zero.
for (const [pixelFormat, size, frameSize] of [["rgb24", "3x2", 18], ["yuv420p", "3x3", 17]] as const) {
  for (const [rate, micros, first] of [
    [5, 499999, 2], [5, 500000, 3], [5, 500001, 3],
    [8, 312499, 2], [8, 312500, 3], [8, 312501, 3],
    [25, 99999, 2], [25, 100000, 3], [25, 100001, 3]
  ] as const) it(`seeks ${pixelFormat} at ${rate} fps to ${micros}us`, async () => {
    const result = await probe(pixelFormat, size, frameSize, rate, `${micros}us%+#2`, "packet=pts,dts,duration,pos,size");
    expect(result.packets).toEqual([first, first + 1].map(pts => ({
      pts, dts: pts, duration: 1, pos: String(pts * frameSize), size: String(frameSize)
    })));
  });

  it(`selects decoded ${pixelFormat} frames after rounding the seek`, async () => {
    const result = await probe(pixelFormat, size, frameSize, 5, "0.57%+#2", "frame=pts,pkt_pos,pkt_size,key_frame");
    expect(result.frames).toEqual([3, 4].map(pts => ({ pts, key_frame: 1, pkt_pos: String(pts * frameSize), pkt_size: String(frameSize) })));
  });
}

it.each([
  ["rgb24", "3x2", 18, ["c957daf63da2748bbb04c0fa9b102c5df7d133501fa8ebe6422075ef6c024871", "7450e9560f1552f49c133b55a19378b7c6a16770b16f77f45efa8dac11974763"]],
  ["yuv420p", "3x3", 17, ["47334d3f09058964dd46e81f375040dd43005d55d5b7894f128ca1a0b3c57e04", "20bb1963f881b00baec4cc51ea6116e1652ad49b818e8c073c2d3ca8a1104df7"]]
] as const)("hashes the selected %s payloads", async (format, size, frameSize, hashes) => {
  const result = await probe(format, size, frameSize, 5, "0.57%+#2", "packet=data_hash", true);
  expect(result.packets).toEqual(hashes.map(hash => ({ data_hash: `SHA256:${hash}` })));
});

it.each([
  ["0.4%+#2", [2, 3]],
  ["0.5%+#2,0.4%+#2", [3, 4, 2, 3]],
  ["0.5%+#2,%+#2", [3, 4, 6, 7]],
  ["0.4%+#1,+0.1%+#2", [2, 4, 5]]
] as const)("preserves aligned, overlapping and resumed intervals: %s", async (interval, expected) => {
  const result = await probe("rgb24", "3x2", 18, 5, interval, "packet=pts");
  expect(result.packets).toEqual(expected.map(pts => ({ pts })));
});
