import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

for (const [fixture, format, codec] of [
  ["safe-bash-command-audio/vbr.mp3", "mp3", "mp3"],
  ["safe-bash-command-audio/tone.flac", "flac", "flac"],
  ["safe-bash-command-audio/tone.ogg", "ogg", "vorbis"],
  ["mp4-ast/tone-opus.ogg", "ogg", "opus"]
] as const) for (const explicit of [false, true]) for (const route of ["file", "stdin", "sync"]) {
  it(`reports zero compressed sample depth for ${codec}, ${route}, explicit=${explicit}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url));
    const args = ["-v", "error", ...(explicit ? ["-f", format] : []),
      "-show_streams", "-show_format", "-of", "json", route === "stdin" ? "pipe:0" : `/input.${format}`];
    let output = "";
    if (route === "sync") output = evalSyncFfprobe(undefined, args, () => bytes)!;
    else {
      const fs = createMemoryFuseFileSystem();
      try {
        if (route === "file") await writeFuseFile(fs, `/input.${format}`, bytes);
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            if (route === "stdin") for (let offset = 0; offset < bytes.length; offset += 97) yield bytes.subarray(offset, offset + 97);
          } },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
        });
        expect(result.exitCode).toBe(0);
      } finally { await fs.destroy(); }
    }
    expect(JSON.parse(output).streams[0]).toMatchObject({ codec_name: codec, bits_per_sample: 0 });
  });
}
