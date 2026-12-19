import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Recorded FFprobe 5.1.4 (@ffmpeg/core 0.12.10) projections. The codec's
// profile/header matrix lives in mp4-ast; these exercise command projection.
for (const [name, fields, expected] of [
  ["vp9-stereo", "pict_type", [..."IPPPP"].map(pict_type => ({ pict_type }))],
  ["vp9-alpha", "pict_type,key_frame,interlaced_frame,top_field_first", [..."IP"].map(pict_type => ({
    pict_type, key_frame: Number(pict_type === "I"), interlaced_frame: 0, top_field_first: 0
  }))]
] as const) {
  it(`projects VP9 picture types for ${name}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/mp4-ast/${name}.webm`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.webm", bytes);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand({ limits: {
      maxMemoryBytes: 4194304, maxInputBytes: bytes.length, maxOutputBytes: 8192, maxCpuMs: 1000
    } }).execute({
      command: "ffprobe", ...createCommandArguments([
        "-v", "error", "-select_streams", "v", "-show_entries", `frame=${fields}`, "-of", "json", "/in.webm"
      ]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(JSON.parse(output)).toEqual({ frames: expected });
  });
}
