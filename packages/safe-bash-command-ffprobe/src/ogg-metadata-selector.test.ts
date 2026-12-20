import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Recorded FFprobe 7.0.2 fields for FFmpeg 5.1.4 Vorbis and Opus inputs.
for (const codec of ["vorbis", "opus"]) {
  const bytes = readFileSync(new URL(`./fixtures/ogg-comments/${codec}-language.ogg`, import.meta.url));
  for (const input of ["/in.ogg", "pipe:0"]) {
    it.each(["m:language:eng", "a:m:language:eng", "m:title:Song0", "m:LANGUAGE", "m:missing", "m:language:fra"])(
      `selects ${codec} comments before projecting fields via ${input}/%s`, async selector => {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/in.ogg", bytes);
        let output = "", diagnostic = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments([
            "-v", "error", "-select_streams", selector, "-show_entries",
            "stream=index,codec_name,sample_rate,channels", "-of", "json", input
          ]),
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() { if (input === "pipe:0") yield bytes; } },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, diagnostic).toBe(0);
        expect(JSON.parse(output).streams).toEqual(selector === "m:missing" || selector === "m:language:fra" ? [] : [
          { index: 0, codec_name: codec, sample_rate: "48000", channels: 1 }
        ]);
      }
    );
  }
}
