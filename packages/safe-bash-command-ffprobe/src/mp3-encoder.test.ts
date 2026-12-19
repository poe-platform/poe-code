import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded ffprobe output: the Xing encoder belongs to the stream; ID3 stays on the format.
for (const variant of ["vbr", "bad-checksum", "bad-encoder", "cbr"]) {
  const bytes = new Uint8Array(readFileSync(new URL(
    `./fixtures/safe-bash-command-audio/${variant === "cbr" ? "cbr" : "vbr"}.mp3`, import.meta.url
  )));
  if (variant === "bad-checksum") bytes[264] = bytes[264]! ^ 1;
  if (variant === "bad-encoder") bytes[230] = bytes[230]! ^ 1;
  for (const route of ["file", "stdin", "sync"]) for (const explicit of [false, true]) {
    it(`reports only verified MP3 encoders: ${variant}, ${route}, explicit=${explicit}`, async () => {
      const args = ["-v", "error", ...(explicit ? ["-f", "mp3"] : []),
        "-show_streams", "-show_format", "-of", "json", route === "stdin" ? "pipe:0" : "/in.mp3"];
      let output = "";
      if (route === "sync") output = evalSyncFfprobe(undefined, args, () => bytes)!;
      else {
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, "/in.mp3", bytes);
          const result = await createFfprobeCommand().execute({
            command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
            signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {
              for (let offset = 0; offset < bytes.length; offset += 97) yield bytes.subarray(offset, offset + 97);
            } },
            stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
          });
          expect(result.exitCode).toBe(0);
        } finally { await fs.destroy(); }
      }
      const result = JSON.parse(output);
      expect(result.streams[0].tags?.encoder).toBe(variant === "vbr" ? "Lavc63.1." : undefined);
      expect(result.format.tags).toEqual({ title: "Audio differential", encoder: "Lavf63.1.101" });
    });
  }
}

for (const writer of ["json", "default", "ini", "compact", "csv", "flat"]) {
  it(`keeps stream and retained format encoders separate in ${writer}`, async () => {
    const { parseAudio } = await import("@poe-code/audio-ast");
    const { formatAudioProbe, parseArguments } = await import("./probe.js");
    const { formatTaggedAudio } = await import("./tag-format.js");
    const bytes = readFileSync(new URL("./fixtures/safe-bash-command-audio/vbr.mp3", import.meta.url));
    const audio = parseAudio(bytes);
    const args = ["-show_entries", "stream_tags=encoder:format_tags=encoder", "-of", writer, "/in.mp3"];
    const tags = { count: Object.keys(audio.tags).length, async *entries() {
      for (const [key, value] of Object.entries(audio.tags)) yield { key, text: async function* () { yield value; } };
    } };
    let output = "";
    for await (const chunk of formatTaggedAudio({ ...audio, tags: {} }, bytes.length, args, tags)) output += chunk;
    expect(output).toContain("Lavc63.1.");
    expect(output).toContain("Lavf63.1.101");
    expect(output).toBe(formatAudioProbe(audio, bytes.length, parseArguments(args)));
  });
}
