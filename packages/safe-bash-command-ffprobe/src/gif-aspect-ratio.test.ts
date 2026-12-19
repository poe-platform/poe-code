import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

for (const [aspect, ratio] of [[0, undefined], [17, "1:2"]] as const) {
  it(`projects GIF stream and frame ratios for pixel aspect byte ${aspect}`, async () => {
    const bytes = Buffer.from("R0lGODlhBAAEAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAABAAEAAACBISPCQUAIfkEAFoAAAAsAAAAAAQABACAAIAAAAAAAgSEjwkFACH5BAAKAAAALAAAAAAEAAQAgAAA/wAAAAIEhI8JBQA7", "base64");
    bytes[12] = aspect;
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.gif", bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe",
        ...createCommandArguments(["-v", "error", "-show_entries",
          "stream=width,height,sample_aspect_ratio,display_aspect_ratio:frame=width,height,sample_aspect_ratio",
          "-of", "json", "/in.gif"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      const frame = { width: 4, height: 4, ...(ratio ? { sample_aspect_ratio: ratio } : {}) };
      expect(JSON.parse(output)).toEqual({
        programs: [], stream_groups: [],
        streams: [{ ...frame, ...(ratio ? { display_aspect_ratio: ratio } : {}) }],
        frames: [frame, frame, frame]
      });
    } finally { await fs.destroy(); }
  });
}
