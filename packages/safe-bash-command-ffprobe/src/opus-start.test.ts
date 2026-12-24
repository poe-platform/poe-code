import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import cases from "./fixtures/opus-start.json" with { type: "json" };

// Recorded FFprobe 7.0.2 output. FFmpeg 7.0.2 libopus encoded 8 kHz s16le
// PCM: 960 mono samples and 1600 stereo samples, with title=first/second.
// Sample (i, channel c) = round(1800 * sin(i * (.17 + c * .013) + c * .3)).
const entries = "stream=index,codec_name,sample_rate,channels,time_base,start_pts,start_time,duration_ts,duration:stream_tags=title:format=nb_streams,start_time,duration,size,bit_rate";
for (const fixture of cases) for (const explicit of [false, true]) {
  for (const route of ["retained", "stream", "stdin"]) {
    it(`preserves ${fixture.name} Opus starts via ${route}, explicit=${explicit}`, async () => {
      const bytes = Buffer.from(fixture.base64, "base64");
      const base = createMemoryFuseFileSystem();
      await writeFuseFile(base, "/in.ogg", bytes);
      const fs = new Proxy(base, { get(target, key) {
        if (key === "fileInfo" && route === "stream") return async (...args: Parameters<NonNullable<typeof base.fileInfo>>) => ({
          ...await target.fileInfo!(...args), seekable: false
        });
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
      for (const selector of fixture.name === "single" ? [undefined] : [undefined, "0", "a:1", "1", "a:2"]) {
        let output = "", diagnostic = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments([
            "-v", "error", "-of", "json", "-show_entries", entries,
            ...(explicit ? ["-f", "ogg"] : []),
            ...(selector ? ["-select_streams", selector] : []),
            route === "stdin" ? "pipe:0" : "/in.ogg"
          ]), cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            if (route === "stdin") for (let offset = 0; offset < bytes.length; offset += 97) yield bytes.subarray(offset, offset + 97);
          } },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, diagnostic).toBe(0);
        const actual = JSON.parse(output);
        expect(actual.streams).toEqual(fixture.expected.streams.filter(stream =>
          selector === undefined || stream.index === Number(selector.startsWith("a:") ? selector.slice(2) : selector)));
        expect(actual.format).toEqual(fixture.expected.format);
      }
    });
  }
}
