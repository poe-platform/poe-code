import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Native FFmpeg/libvpx-vp9 fixture, with BT.2020/PQ broadcast Colour tags.
const bytes = readFileSync(new URL("./fixtures/mp4-ast/vp9-hdr.webm", import.meta.url));

for (const mode of ["file", "stdin", "sync"]) {
  it(`reports WebM HDR Colour through ffprobe via ${mode}`, async () => {
    const args = ["-v", "error", "-select_streams", "v", "-show_entries",
      "stream=codec_name,width,height,color_range,color_space,color_transfer,color_primaries",
      "-of", "json", mode === "file" ? "/input.webm" : "-"];
    let output = "", diagnostic = "";
    if (mode === "sync") output = evalSyncFfprobe(bytes, args)!;
    else {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.webm", bytes);
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          for (let offset = 0; offset < bytes.length; offset += 127) yield bytes.subarray(offset, offset + 127);
        } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
    }
    expect(JSON.parse(output).streams).toEqual([{
      codec_name: "vp9", width: 32, height: 24, color_range: "tv",
      color_space: "bt2020nc", color_transfer: "smpte2084", color_primaries: "bt2020", side_data_list: [{}]
    }]);
  });
}
