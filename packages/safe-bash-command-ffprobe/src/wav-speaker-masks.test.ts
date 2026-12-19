import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./index.js";

// Canonical names from FFmpeg n7.0.2 libavutil/channel_layout.c.
for (const [mask, channels, layout] of [
  [311, 6, "hexagonal"],
  [319, 7, "6.1(back)"],
  [1731, 6, "6.0(front)"],
  [1735, 7, "7.0(front)"],
  [1739, 7, "6.1(front)"],
  [1743, 8, "7.1(wide-side)"],
  [1847, 8, "octagonal"],
  [20495, 6, "3.1.2"],
  [20543, 8, "5.1.2"],
  [22079, 10, "7.1.2"],
  [184371, 8, "cube"],
  [184383, 10, "5.1.4"],
  [185919, 12, "7.1.4"],
  [186111, 14, "9.1.4"],
  [255, 8, "7.1(wide)"],
  [12, 2, "2 channels (FC+LFE)"],
  [0, 2, undefined]
] as const) {
  for (const bits of [16, 24]) for (const input of ["/in.wav", "-"]) {
    it(`describes WAV mask ${mask} with ${bits}-bit samples via ${input}`, async () => {
      const blockAlign = channels * bits / 8;
      const bytes = new Uint8Array(68 + 4 * blockAlign);
      const view = new DataView(bytes.buffer);
      const encoder = new TextEncoder();
      bytes.set(encoder.encode("RIFF"));
      view.setUint32(4, bytes.length - 8, true);
      bytes.set(encoder.encode("WAVEfmt "), 8);
      view.setUint32(16, 40, true);
      view.setUint16(20, 0xfffe, true);
      view.setUint16(22, channels, true);
      view.setUint32(24, 48000, true);
      view.setUint32(28, 48000 * blockAlign, true);
      view.setUint16(32, blockAlign, true);
      view.setUint16(34, bits, true);
      view.setUint16(36, 22, true);
      view.setUint16(38, bits, true);
      view.setUint32(40, mask, true);
      bytes.set([1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113], 44);
      bytes.set(encoder.encode("data"), 60);
      view.setUint32(64, bytes.length - 68, true);
      const fs = createMemoryFuseFileSystem();
      if (input !== "-") await writeFuseFile(fs, input, bytes);
      for (const selection of [["-show_entries", "stream=channels,channel_layout"], ["-show_streams"]]) {
        let output = "", diagnostic = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe",
          ...createCommandArguments(["-v", "error", ...selection, "-of", "json", input]),
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, diagnostic).toBe(0);
        const [stream] = JSON.parse(output).streams;
        expect(stream.channels).toBe(channels);
        expect(stream.channel_layout).toBe(layout);
        if (selection[0] === "-show_entries")
          expect(stream).toEqual({ channels, ...(layout ? { channel_layout: layout } : {}) });
        if (layout === undefined) expect(stream).not.toHaveProperty("channel_layout");
      }
    });
  }
}
