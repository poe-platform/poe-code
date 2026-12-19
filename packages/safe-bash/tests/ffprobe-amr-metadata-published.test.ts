import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

test("bundled ffprobe distinguishes standalone AMR metadata from 3GP tracks", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfprobeCommand();
  try {
    for (const band of ["nb", "wb"]) for (const extension of ["amr", "3gp"]) {
      const filename = `amr-copy-${band}.${extension}`;
      const bytes = readFileSync(new URL(`../../mp4-ast/src/fixtures/${filename}`, import.meta.url));
      const rate = band === "nb" ? 8000 : 16000;
      const count = band === "nb" ? 7 : 6;
      await writeFuseFile(fs, `/${filename}`, bytes);
      for (const input of [`/${filename}`, "pipe:0"]) {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: "ffprobe", args: ["-v", "error", "-show_streams", "-show_packets", "-count_packets", "-of", "json", input],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: { async *[Symbol.asyncIterator]() {
            if (input === "pipe:0") for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, `${filename} ${input}: ${stderr}`);
        assert.equal(stderr, "");
        const probe = JSON.parse(stdout);
        assert.equal(probe.streams.length, 1);
        const stream = probe.streams[0];
        for (const [field, value] of Object.entries({ codec_name: `amr_${band}`,
          codec_tag_string: band === "nb" ? "samr" : "sawb", sample_rate: String(rate),
          channels: 1, channel_layout: "mono", time_base: `1/${rate}`, nb_read_packets: String(count) })) {
          assert.equal(stream[field], value, `${filename} ${input}: ${field}`);
        }
        assert.equal(stream.disposition.default, extension === "amr" ? 0 : 1);
        if (extension === "3gp") {
          assert.equal(stream.id, "0x1");
          assert.equal(stream.tags.language, "und");
          assert.equal(stream.nb_frames, String(count));
        } else {
          for (const field of ["id", "tags", "nb_frames"]) assert.equal(Object.hasOwn(stream, field), false, field);
          let offset = band === "nb" ? 6 : 9;
          const size = band === "nb" ? 32 : 61;
          assert.equal(probe.packets.length, count);
          for (const [index, packet] of probe.packets.entries()) {
            assert.equal(packet.pos, String(offset));
            assert.equal(packet.size, String(size));
            assert.equal(packet.pts, index * rate / 50);
            assert.equal(packet.duration, rate / 50);
            offset += size;
          }
          assert.equal(offset, bytes.length);
        }
      }
    }
  } finally { await fs.destroy(); }
});
