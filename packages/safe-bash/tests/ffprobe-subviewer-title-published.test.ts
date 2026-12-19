import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

test("bundled ffprobe retains SubViewer INFORMATION titles and cue packets", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfprobeCommand();
  const input = "[INFORMATION]\n[TITLE]Fixture\n[END INFORMATION]\n[SUBTITLE]\n"
    + "00:00:01.24,00:00:02.80\nFirst line[br]continuation\n\n"
    + "00:00:03.40,00:00:05.00\nLast & final\n";
  const packets = ["First line[br]continuation", "Last & final"].map((text, index) => ({
    pts: [1240, 3400][index], duration: [1560, 1600][index], size: String(Buffer.byteLength(text)),
    data_hash: `SHA256:${createHash("sha256").update(text).digest("hex")}`
  }));
  try {
    for (const bom of ["", "\uFEFF"]) {
      const bytes = new TextEncoder().encode(bom + input);
      await writeFuseFile(fs, "/input", bytes);
      for (const explicit of [false, true]) {
        for (const pipe of [false, true]) {
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          const result = await command.execute({ command: command.name,
            args: ["-v", "error", ...(explicit ? ["-f", "subviewer"] : []),
              "-show_entries", "stream=codec_name,codec_type,time_base:format=format_name:format_tags:packet=pts,duration,size,data_hash",
              "-show_data_hash", "sha256", "-show_packets", "-of", "json", pipe ? "pipe:0" : "/input"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            stdin: pipe ? { async *[Symbol.asyncIterator]() {
              for (let offset = 0; offset < bytes.length; offset += 3) yield bytes.subarray(offset, offset + 3);
            } } : toByteSource(""),
            stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
            stderr: { async write(chunk) { stderr.push(chunk.slice()); } }
          });
          const route = JSON.stringify({ bom: Boolean(bom), explicit, pipe });
          assert.equal(result.exitCode, 0, `${route}: ${Buffer.concat(stderr)}`);
          const output = JSON.parse(Buffer.concat(stdout).toString());
          assert.deepEqual(output.format, { format_name: "subviewer", tags: { title: "Fixture" } }, route);
          assert.deepEqual(output.streams, [{ codec_name: "subviewer", codec_type: "subtitle", time_base: "1/1000" }], route);
          assert.equal(output.packets.length, packets.length, route);
          assert.partialDeepStrictEqual(output.packets, packets, route);
        }
      }
    }
  } finally {
    await fs.destroy();
  }
});
