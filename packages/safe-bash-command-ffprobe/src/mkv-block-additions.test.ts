import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Recorded FFprobe 5.1.4 projections, with FFprobe 7's third packet flag.
for (const [fields, packets] of [
  ["packet=pts:packet_side_data=side_data_type", [
    { pts: 0, side_data_list: [{ side_data_type: "Matroska BlockAdditional" }] },
    { pts: 500, side_data_list: [{ side_data_type: "Matroska BlockAdditional" }] }
  ]],
  ["packet=pts,pos,size,flags", [
    { pts: 0, pos: "502", size: "39", flags: "K__", side_data_list: [{}] },
    { pts: 500, pos: "587", size: "15", flags: "___", side_data_list: [{}] }
  ]]
] as const) {
  it(`projects VP9 alpha additions for ${fields}`, async () => {
    const bytes = readFileSync(new URL("./fixtures/mp4-ast/vp9-alpha.webm", import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.webm", bytes);
    let output = "", diagnostic = "", decodedFrames: number | undefined;
    const result = await createFfprobeCommand({
      limits: { maxMemoryBytes: 4194304, maxInputBytes: bytes.length, maxOutputBytes: 8192, maxCpuMs: 1000, maxFrames: 0 },
      onMetrics: metrics => { decodedFrames = metrics.decodedFrames; }
    }).execute({
      command: "ffprobe", ...createCommandArguments([
        "-v", "error", "-select_streams", "v", "-show_entries", fields, "-of", "json", "/in.webm"
      ]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    expect(decodedFrames).toBe(0);
    expect(JSON.parse(output)).toEqual({ packets });
  });
}
