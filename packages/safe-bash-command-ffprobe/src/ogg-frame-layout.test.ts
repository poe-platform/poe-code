import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { oggCrc } from "@poe-code/audio-ast";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

for (const [fixture, channels, channel_layout, mapping] of [
  ["safe-bash-command-audio/tone.ogg", 2, "stereo", undefined],
  ["mp4-ast/tone-opus.ogg", 1, "mono", undefined],
  ["safe-bash-command-audio/tone.m4a", 2, "stereo", undefined],
  ["mp4-ast/tone-opus.ogg", 6, "5.1", 1],
  ["mp4-ast/tone-opus.ogg", 1, undefined, 255]
] as const) {
  let bytes: Uint8Array = readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url));
  if (mapping !== undefined) {
    // Extend the fixture's one-packet OpusHead page with its mapping table.
    const mapped = new Uint8Array(bytes.length + 2 + channels);
    mapped.set(bytes.subarray(0, 47));
    mapped.set(bytes.subarray(47), 49 + channels);
    mapped[27] = 21 + channels;
    mapped[37] = channels;
    mapped[46] = mapping;
    mapped[47] = channels;
    for (let i = 0; i < channels; i++) mapped[49 + i] = i;
    new DataView(mapped.buffer).setUint32(22, oggCrc(mapped.subarray(0, 49 + channels)), true);
    bytes = mapped;
  }
  const expected = { channels, ...(channel_layout ? { channel_layout } : {}) };
  for (const input of ["/in.ogg", "pipe:0"]) {
    for (const entries of ["stream=channels,channel_layout:frame=channels,channel_layout", "frame=channels,channel_layout", "stream=channels,channel_layout"]) {
      it(`retains ${channel_layout} on ${fixture} mapping ${mapping} frames via ${input} selecting ${entries}`, async () => {
        const fs = createMemoryFuseFileSystem();
        if (input !== "pipe:0") await writeFuseFile(fs, input, bytes);
        const args = ["-v", "error", "-show_entries", entries, "-of", "json", input];
        let output = "", diagnostic = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            for (let offset = 0; offset < bytes.length; offset += 97) yield bytes.subarray(offset, offset + 97);
          } },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, diagnostic).toBe(0);
        for (const text of [output, ...(input === "pipe:0" ? [] : [evalSyncFfprobe(undefined, args, () => bytes)!])]) {
          const probe = JSON.parse(text);
          if (entries.includes("frame=")) {
            expect(probe.frames.length).toBeGreaterThan(0);
            for (const frame of probe.frames) expect(frame).toEqual(expected);
          } else expect(probe).not.toHaveProperty("frames");
          if (entries.startsWith("stream=")) expect(probe.streams).toEqual([expected]);
          else expect(probe).not.toHaveProperty("streams");
        }
      });
    }
  }
}
