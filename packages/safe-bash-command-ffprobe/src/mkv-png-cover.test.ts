import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/mkv-png-cover.json", import.meta.url), "utf8"));
const bytes = Buffer.from(fixture.inputHex, "hex");
const limits = { maxMemoryBytes: 1048576, maxInputBytes: 535, maxOutputBytes: 4096, maxCpuMs: 1000 };

for (const { selector, count, interval } of [
  ...["3", "v", "V"].flatMap(selector => [false, true].map(count => ({ selector, count, interval: false }))),
  { selector: "3", count: true, interval: true }
]) {
  it(`reports Matroska PNG cover ${count ? "counts" : "frames"} selected by ${selector}, interval=${interval}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.mkv", bytes);
    const args = ["-v", "error", "-select_streams", selector,
      ...(interval ? ["-read_intervals", "%+#1"] : []),
      ...(count ? ["-count_packets", "-count_frames"] : []), "-show_entries",
      count ? "stream=index,nb_read_frames,nb_read_packets" : "frame=stream_index,width,height,pix_fmt",
      "-of", "json", "/in.mkv"];
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand({ limits }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    const expected = count ? { programs: [], stream_groups: [], streams: selector === "V" ? []
      : [{ index: 3, nb_read_frames: "1", nb_read_packets: "1" }] }
      : { frames: selector === "V" ? [] : fixture.frames };
    expect(JSON.parse(output)).toEqual(expected);
    if (!interval) expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
  });
}

it("does not produce cover frames when cancelled", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.mkv", bytes);
  let output = "";
  const result = createFfprobeCommand({ limits }).execute({
    command: "ffprobe", ...createCommandArguments(["-show_frames", "-of", "json", "/in.mkv"]),
    cwd: "/", env: {}, fs, signal: AbortSignal.abort(), stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write() {} }
  });
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(output).toBe("");
});

it("keeps concatenated cover frames untimed", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.mkv", bytes);
  await writeFuseFile(fs, "/list", new TextEncoder().encode("ffconcat version 1.0\nfile in.mkv\nfile in.mkv\n"));
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand({ limits: { ...limits, maxInputBytes: 2048 } }).execute({
    command: "ffprobe", ...createCommandArguments(["-f", "concat", "-select_streams", "3", "-show_entries",
      "frame=stream_index,width,height,pix_fmt,pts,pts_time", "-of", "json", "/list"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  expect(JSON.parse(output)).toEqual({ frames: [...fixture.frames, ...fixture.frames] });
});
