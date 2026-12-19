import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// ffmpeg -v error -f lavfi -i sine=frequency=440:sample_rate=8000:duration=0.2 -c:a flac -f flac -
// FFprobe n7.0.2 omits unknown duration/bitrate for both this file and stdin.
for (const known of [false, true]) for (const file of [false, true]) for (const explicit of [false, true]) {
  it(`preserves FLAC metadata with ${known ? "known" : "unknown"} sample count via ${file ? "file" : "stdin"}, explicit=${explicit}`, async () => {
    const bytes = new Uint8Array(readFileSync(new URL("./fixtures/unknown-duration.flac", import.meta.url)));
    const view = new DataView(bytes.buffer);
    const sampleMask = 0xfffffffffn;
    expect(view.getBigUint64(18) & sampleMask).toBe(0n);
    if (known) view.setBigUint64(18, (view.getBigUint64(18) & ~sampleMask) | 1600n);
    const args = ["-v", "quiet", ...(explicit ? ["-f", "flac"] : []), "-show_entries", "stream=duration_ts,duration,bit_rate:format=duration,size,bit_rate", "-of", "json", file ? "/input.flac" : "-"];
    const expected = {
      streams: [known ? { duration_ts: 1600, duration: "0.200000", ...(explicit ? { bit_rate: "27600" } : {}) } : {}],
      format: known ? { duration: "0.200000", size: "8976", bit_rate: "359040" } : { size: "8976" }
    };
    const fs = createMemoryFuseFileSystem();
    if (file) await writeFuseFile(fs, "/input.flac", bytes);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { if (!file) yield bytes; } },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(JSON.parse(output).streams).toEqual(expected.streams);
    expect(JSON.parse(output).format).toEqual(expected.format);
    const sync = JSON.parse(evalSyncFfprobe(file ? undefined : bytes, args, () => bytes)!);
    expect(sync.streams).toEqual(expected.streams);
    expect(sync.format).toEqual(expected.format);
  });
}
