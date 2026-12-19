import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { it } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Retained 8000 Hz PCM16 inputs with one 37-sample verbatim frame per channel.
for (const [channels, channel_layout] of [[2, "stereo"], [6, "5.1(side)"]] as const) {
  for (const input of ["/in.flac", "-"]) {
    it(`reports the ${channels}-channel FLAC frame layout via ${input}`, async () => {
      const bytes = readFileSync(new URL(`./fixtures/flac-frame-layout-${channels}.flac`, import.meta.url));
      const fs = createMemoryFuseFileSystem();
      try {
        if (input !== "-") await writeFuseFile(fs, input, bytes);
        for (const selection of [["-show_entries", "frame=channels,channel_layout"], ["-show_frames"]]) {
          let output = "", diagnostic = "";
          const result = await createFfprobeCommand().execute({
            command: "ffprobe",
            ...createCommandArguments(["-v", "error", ...selection, "-of", "json", input]),
            cwd: "/", env: {}, fs, signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {
              for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
            } },
            stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
          });
          assert.equal(result.exitCode, 0, diagnostic);
          const { frames } = JSON.parse(output);
          assert.equal(frames.length, 1);
          if (selection[0] === "-show_entries") assert.deepEqual(frames[0], { channels, channel_layout });
          else {
            assert.equal(frames[0].channels, channels);
            assert.equal(frames[0].channel_layout, channel_layout);
            assert.equal(frames[0].nb_samples, 37);
          }
        }
      } finally { await fs.destroy(); }
    });
  }
}
