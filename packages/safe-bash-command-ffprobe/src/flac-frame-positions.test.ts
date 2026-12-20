import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// FFmpeg 7.0.2 via @libav.js/variant-default-cli 6.0.7; mp4-ast covers other rates.
const frames = [
  { pts: 0, pkt_pos: "8286", pkt_size: "281", nb_samples: 576 },
  { pts: 576, pkt_pos: "8567", pkt_size: "285", nb_samples: 576 },
  { pts: 1152, pkt_pos: "8852", pkt_size: "286", nb_samples: 576 },
  { pts: 1728, pkt_pos: "9138", pkt_size: "285", nb_samples: 576 },
  { pts: 2304, pkt_pos: "9423", pkt_size: "12", nb_samples: 1 }
];

for (const [file, maxOutputBytes] of [[true, 8192], [false, 8192], [true, 32]] as const) {
  it(`projects FLAC frame positions through ${file ? "file" : "stdin"} input with ${maxOutputBytes} output bytes`, async () => {
    const bytes = readFileSync(new URL("./fixtures/frame-positions.flac", import.meta.url));
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      if (file) await writeFuseFile(fs, "/in.flac", bytes);
      const result = await createFfprobeCommand({ limits: {
        maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments([
          "-v", "error", "-show_entries", file ? "frame=pkt_pos" : "frame=nb_samples,pts,pkt_pos,pkt_size",
          "-of", "json", file ? "/in.flac" : "-"
        ]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (!file) for (let offset = 0; offset < bytes.length; offset += 127) yield bytes.subarray(offset, offset + 127);
        } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      if (maxOutputBytes === 32) {
        expect(result.exitCode).toBe(1);
        expect(diagnostic).toContain("maxOutputBytes");
        expect(output).toBe("");
      } else {
        expect(result.exitCode, diagnostic).toBe(0);
        expect(diagnostic).toBe("");
        expect(JSON.parse(output)).toEqual({ frames: file ? frames.map(({ pkt_pos }) => ({ pkt_pos })) : frames });
      }
    } finally { await fs.destroy(); }
  });
}
