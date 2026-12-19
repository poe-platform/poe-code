import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Recorded FFprobe 5.1.4 (@ffmpeg/core 0.12.10) expectations; reuse original fixtures.
for (const [name, types] of [["stereo-none", ["I", "P"]], ["projection-flat", ["I", "I"]]] as const) {
  for (const fields of ["pict_type", "pict_type,key_frame,interlaced_frame,top_field_first,pix_fmt"]) {
    it(`projects VP8 ${fields} for ${name}`, async () => {
      const bytes = readFileSync(new URL(`./fixtures/mp4-ast/${name}.mkv`, import.meta.url));
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.mkv", bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand({ limits: {
        maxMemoryBytes: 4194304, maxInputBytes: bytes.length, maxOutputBytes: 8192, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments([
          "-v", "error", "-select_streams", "v", "-show_entries", `frame=${fields}`, "-of", "json", "/in.mkv"
        ]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(JSON.parse(output).frames).toEqual(types.map(pict_type => fields === "pict_type"
        ? { pict_type }
        : { pict_type, key_frame: Number(pict_type === "I"), pix_fmt: "yuv420p", interlaced_frame: 0, top_field_first: 0 }));
    });
  }
}
