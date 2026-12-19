import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { MediaBudgetTracker, icoAst } from "@poe-code/mp4-ast";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "./fixtures/ico-timing.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4: ICO directory entries supply no frame timing.
const entries = "stream=index,time_base,r_frame_rate,avg_frame_rate,duration,nb_frames:format=duration,bit_rate";
for (const { name, inputHex, expected } of fixtures) {
  it(`reports untimed ${name} ICO streams through automatic and explicit probing`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.ico", Buffer.from(inputHex, "hex"));
      for (const inputOptions of [[], ["-f", "ico"]]) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe",
          ...createCommandArguments(["-v", "error", ...inputOptions, "-show_entries", entries, "-of", "json", "/in.ico"]),
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        expect(JSON.parse(stdout)).toEqual(expected);
      }
    } finally { await fs.destroy(); }
  });
}

it("keeps the selected ICO image and untimed metadata in synchronous probing", () => {
  const fixture = fixtures.find(fixture => fixture.name === "bmp-rgba")!;
  const args = ["-v", "error", "-select_streams", "v:1", "-show_entries", `${entries},size:stream=codec_name,width,height`, "-of", "json", "/in.ico"];
  const bytes = Buffer.from(fixture.inputHex, "hex");
  expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual({
    ...fixture.expected,
    streams: [{ ...fixture.expected.streams[1], codec_name: "png", width: 8, height: 8 }],
    format: { size: String(bytes.length) }
  });
});

it("retains ICO pixel, memory, frame and CPU bounds when probing untimed streams", () => {
  const bytes = Buffer.from(fixtures.find(fixture => fixture.name === "bmp-rgba")!.inputHex, "hex");
  for (const limits of [{ maxPixelsPerFrame: 63 }, { maxMemoryBytes: 453 }, { maxFrames: 1 }, { maxCpuMs: -1 }]) {
    expect(() => icoAst().probe(bytes, { budget: new MediaBudgetTracker(limits) }))
      .toThrow(Object.keys(limits)[0]);
  }
  const result = icoAst().probe(bytes, { budget: new MediaBudgetTracker({ maxPixelsPerFrame: 64, maxMemoryBytes: 454, maxFrames: 2 }) });
  expect(result.streams.map(stream => [stream.width, stream.height])).toEqual([[4, 4], [8, 8]]);
});
