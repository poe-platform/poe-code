import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Compact recorded FFprobe 5.1.4 rows; no native reference process is needed.
for (const [file, count, padding] of [
  ["opus-padding-mono.webm", 51, 648], ["opus-remux.mkv", 38, 168]
] as const) {
  it(`projects Matroska packet padding for ${file} under bounded command limits`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/mp4-ast/${file}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      await writeFuseFile(fs, "/input", bytes);
      const result = await createFfprobeCommand({ limits: {
        maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000, maxFrames: 0
      } }).execute({
        command: "ffprobe", ...createCommandArguments([
          "-v", "error", "-select_streams", "a", "-show_entries",
          "packet=pts:packet_side_data=side_data_type,skip_samples,discard_padding", "-of", "json", "/input"
        ]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      expect(JSON.parse(output)).toEqual({ packets: Array.from({ length: count }, (_, index) => ({
        pts: index === 0 ? -7 : index * 20 - 6,
        ...(index === count - 1 ? { side_data_list: [{ side_data_type: "Skip Samples",
          skip_samples: 0, discard_padding: padding }] } : {})
      })) });
    } finally { await fs.destroy(); }
  });
}
