import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Native standalone AMR headers declare codec/clock, but no container track metadata.
for (const band of ["nb", "wb"]) for (const route of ["file", "stdin"]) {
  it(`omits invented AMR-${band} track metadata via ${route}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/mp4-ast/amr-copy-${band}.amr`, import.meta.url));
    const rate = band === "nb" ? 8000 : 16000;
    const count = band === "nb" ? 7 : 6;
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.amr", bytes);
      for (const counted of [false, true]) {
        let output = "", diagnostic = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(["-v", "error", "-show_streams",
            ...(counted ? ["-f", "amr", "-show_packets", "-count_packets"] : []),
            "-of", "json", route === "file" ? "/input.amr" : "pipe:0"]), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          } },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, diagnostic).toBe(0);
        const probe = JSON.parse(output);
        expect(probe.streams).toHaveLength(1);
        const stream = probe.streams[0];
        expect(stream).toMatchObject({ codec_name: `amr_${band}`, codec_tag_string: band === "nb" ? "samr" : "sawb",
          sample_rate: String(rate), channels: 1, channel_layout: "mono", time_base: `1/${rate}`,
          disposition: { default: 0 } });
        for (const field of ["id", "tags", "nb_frames"]) expect(stream).not.toHaveProperty(field);
        if (!counted) {
          expect(stream).not.toHaveProperty("nb_read_packets");
          continue;
        }
        expect(stream.nb_read_packets).toBe(String(count));
        expect(probe.packets).toHaveLength(count);
        let offset = band === "nb" ? 6 : 9;
        const size = band === "nb" ? 32 : 61;
        for (const [index, packet] of probe.packets.entries()) {
          expect(packet).toMatchObject({ pos: String(offset), size: String(size),
            pts: index * rate / 50, duration: rate / 50 });
          offset += size;
        }
        expect(offset).toBe(bytes.length);
      }
    } finally { await fs.destroy(); }
  });
}
