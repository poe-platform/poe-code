import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parseMp4, serializeMp4 } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe output: JPEG 16x8 and PNG 12x6, each after AAC stream 0.
for (const [format, width, height] of [["jpeg", 16, 8], ["png", 12, 6]] as const) {
  const bytes = readFileSync(new URL(`./fixtures/m4a-${format}-cover.m4a`, import.meta.url));
  for (const selection of ["v", "v:0", "V", "a"]) {
    it(`lists the ${format} artwork frame with selection ${selection}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.m4a", bytes);
      const args = ["-v", "error", "-select_streams", selection, "-show_entries",
        "frame=stream_index,width,height:stream=index,codec_name,nb_read_frames,nb_read_packets",
        "-count_frames", "-count_packets", "-of", "json", "/in.m4a"];
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      const probe = JSON.parse(output);
      if (selection === "a") {
        expect(probe.streams[0]).toMatchObject({ index: 0, codec_name: "aac" });
        expect(probe.frames.length).toBeGreaterThan(0);
        expect(probe.frames.every((frame: { stream_index: number }) => frame.stream_index === 0)).toBe(true);
      } else {
        expect(probe.frames).toEqual(selection === "V" ? [] : [{ stream_index: 1, width, height }]);
        expect(probe.streams).toEqual(selection === "V" ? [] : [{ index: 1, codec_name: format === "jpeg" ? "mjpeg" : "png",
          nb_read_frames: "1", nb_read_packets: "1" }]);
      }
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(probe);
    });
  }
  it(`leaves video selections empty without ${format} artwork`, async () => {
    const document = parseMp4(bytes);
    const metadata = { ...document.metadata };
    delete metadata.coverArt;
    const plain = serializeMp4({ ...document, metadata, tracks: document.tracks.filter(track => !track.disposition?.attached_pic) });
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.m4a", plain);
    let output = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-select_streams", "v", "-show_entries", "frame=stream_index,width,height", "-of", "json", "/in.m4a"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write() {} }
    });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(output)).toEqual({ frames: [] });
  });
}
