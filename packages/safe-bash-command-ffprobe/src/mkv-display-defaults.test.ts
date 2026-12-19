import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Recorded FFprobe 5.1.4 WASM results, matching FFmpeg n7.0.2 Matroska defaults.
for (const name of ["projection-flat", "vp8-field-normal"]) {
  it(`defaults missing display dimensions in ${name}.mkv within probe limits`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/mp4-ast/${name}.mkv`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.mkv", bytes);
    let output = "", diagnostic = "";
    let decodedFrames: number | undefined;
    const result = await createFfprobeCommand({
      onMetrics: metrics => { decodedFrames = metrics.decodedFrames; },
      limits: {
        maxMemoryBytes: 4194304, maxInputBytes: bytes.length,
        maxOutputBytes: 8192, maxCpuMs: 1000
      }
    }).execute({
      command: "ffprobe", ...createCommandArguments([
        "-v", "error", "-select_streams", "v", "-show_entries",
        "stream=index,width,height,sample_aspect_ratio,display_aspect_ratio,field_order",
        "-of", "json", "/in.mkv"
      ]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    expect(decodedFrames).toBe(0);
    expect(JSON.parse(output).streams).toEqual([{
      index: 0, width: 64, height: 32, sample_aspect_ratio: "1:1",
      display_aspect_ratio: "2:1", field_order: "progressive"
    }]);
  });
}
