import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const bytes = readFileSync(new URL("./fixtures/mp4-ast/tone-opus.ogg", import.meta.url));

for (const input of ["/tone.ogg", "pipe:0"]) {
  for (const format of [[], ["-f", "ogg"]]) {
    it(`reports planar float Opus samples for ${input} with ${format.length ? "explicit" : "automatic"} format`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/tone.ogg", bytes);
      const args = ["-v", "error", ...format, "-show_streams", "-show_format", "-of", "json", input];
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (input === "pipe:0")
            for (let offset = 0; offset < bytes.length; offset += 97)
              yield bytes.subarray(offset, offset + 97);
        } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(JSON.parse(output).streams).toEqual([
        expect.objectContaining({ codec_name: "opus", sample_fmt: "fltp" })
      ]);
      if (input !== "pipe:0") {
        expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!).streams).toEqual([
          expect.objectContaining({ codec_name: "opus", sample_fmt: "fltp" })
        ]);
      }
    });
  }
}
