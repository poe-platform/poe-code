import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Compact FFprobe 5.1.4 controls; mp4-ast checks the complete recorded frame matrix.
for (const [file, count, first] of [
  ["aac-lc.flv", 88, { pkt_pos: "242", pkt_size: "225" }],
  ["mp3.flv", 78, { pkt_pos: "320", pkt_size: "208" }],
  ["g711-alaw.flv", 1, { pkt_pos: "220", pkt_size: "256" }],
  ["g711-mulaw.flv", 1, { pkt_pos: "220", pkt_size: "256" }]
] as const) {
  it(`projects decoded frame positions for ${file} under bounded command limits`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/mp4-ast/${file}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      await writeFuseFile(fs, "/in.flv", bytes);
      const result = await createFfprobeCommand({ limits: {
        maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments([
          "-v", "error", "-select_streams", "a", "-show_entries",
          "frame=pkt_pos,pkt_size", "-of", "json", "/in.flv"
        ]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      const { frames } = JSON.parse(output);
      expect(frames).toHaveLength(count);
      expect(frames[0]).toEqual(first);
    } finally { await fs.destroy(); }
  });
}
