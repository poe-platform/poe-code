import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const input = readFileSync(new URL("./fixtures/mp3-jpeg-cover.mp3", import.meta.url));
// Recorded FFprobe projections for ID3v2.3 front-cover JPEG and eight MPEG frames.
const cases = [
  ["packet=stream_index,size,flags", { packets: [{ stream_index: 1, size: "270", flags: "K__" }] }],
  ["frame=stream_index,width,height", { frames: [{ stream_index: 1, width: 16, height: 8 }] }],
  ["stream=index,nb_read_packets,nb_read_frames", { programs: [], stream_groups: [], streams: [{ index: 1, nb_read_frames: "1", nb_read_packets: "1" }] }],
  ["stream_tags=title,comment", { streams: [{ tags: { title: "Front", comment: "Cover (front)" } }] }],
  ["stream=index,codec_name,width,height", { programs: [], stream_groups: [], streams: [{ index: 1, codec_name: "mjpeg", width: 16, height: 8 }] }],
  ["stream_disposition=attached_pic", { streams: [{ disposition: { attached_pic: 1 } }] }]
] as const;

async function probe(bytes: Uint8Array, args: string[]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.mp3", bytes);
  let output = "", stderr = "";
  try {
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000
    } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    return JSON.parse(output);
  } finally { await fs.destroy(); }
}

for (const explicit of [false, true]) for (const [entries, expected] of cases) {
  it(`discovers MP3 cover ${entries}, forced format=${explicit}`, async () => {
    const args = ["-v", "error", "-select_streams", "v", ...(explicit ? ["-f", "mp3"] : []),
      ...(entries.includes("nb_read") ? ["-count_packets", "-count_frames"] : []),
      "-show_entries", entries, "-of", "json", "/in.mp3"];
    expect(await probe(input, args)).toEqual(expected);
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => input)!)).toEqual(expected);
  });
}

it("keeps audio first and discovers the cover without a stream selector", async () => {
  const args = ["-show_entries", "stream=index,codec_name", "-of", "json", "/in.mp3"];
  expect((await probe(input, args)).streams).toEqual([{ index: 0, codec_name: "mp3" }, { index: 1, codec_name: "mjpeg" }]);
});

it("does not invent a cover when only TIT2 remains", async () => {
  const bytes = Buffer.concat([input.subarray(0, 28), input.subarray(327)]);
  bytes[8] = 0; bytes[9] = 18;
  const args = ["-select_streams", "v", "-show_entries", "stream=index", "-of", "json", "/in.mp3"];
  expect((await probe(bytes, args)).streams).toEqual([]);
});

it("hashes the picture packet independently of the ID3 header", async () => {
  const args = ["-select_streams", "v", "-show_data_hash", "sha256", "-show_entries", "packet=data_hash",
    "-of", "json", "/in.mp3"];
  expect(await probe(input, args)).toEqual({ packets: [{
    data_hash: "SHA256:456adb299dfb5e46f24b84990eec6cb4c09d27ce449cc2e86c4fa492df2e3e86"
  }] });
});
