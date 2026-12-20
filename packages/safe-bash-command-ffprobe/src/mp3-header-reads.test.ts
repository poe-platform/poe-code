import { expect, it } from "vitest";
import { writeAudioMetadata } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

function fixture(frames: number) {
  // MPEG-1 Layer III, 128 kbps, mono, 48 kHz, including the Info frame.
  const audio = new Uint8Array(frames * 384);
  for (let offset = 0; offset < audio.length; offset += 384) audio.set([255, 251, 148, 192], offset);
  audio.set(new TextEncoder().encode("Info"), 21);
  const view = new DataView(audio.buffer);
  view.setUint32(25, 3);
  view.setUint32(29, frames - 1);
  view.setUint32(33, audio.length);
  audio.set(new TextEncoder().encode("Lavc"), 37);
  // Encoder delay 576 and padding 576: decoding skips 1105, then discards 47.
  audio.set([36, 2, 64], 58);
  const bytes = writeAudioMetadata(audio, { title: "retained MP3", encoder: "Lavf" });
  return { bytes, start: bytes.length - audio.length };
}

async function run(frames: number, args: string[], cancelAtHeader?: number) {
  const { bytes, start } = fixture(frames);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.mp3", bytes);
  const read = fs.read.bind(fs), release = fs.release.bind(fs);
  const headers: number[] = [], body: number[] = [];
  let output = "", diagnostic = "", closed = 0;
  const controller = new AbortController();
  fs.read = async (...args) => {
    const offset = Number(args[2]), length = args[3];
    if (offset >= start && (offset - start) % 384 === 0 && length === 4) {
      headers.push(offset);
      if (headers.length === cancelAtHeader) controller.abort(new Error("cancelled MPEG scan"));
    } else if (offset >= start) body.push(length);
    expect(length).toBeLessThanOrEqual(16384);
    return read(...args);
  };
  fs.release = async (...args) => { closed++; return release(...args); };
  try {
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-v", "error", ...args, "-of", "json", "/in.mp3"]),
      cwd: "/", env: {}, fs, signal: controller.signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { expect(closed).toBeGreaterThan(0); output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    return { output: JSON.parse(output), headers, body, start };
  } finally { await fs.destroy(); }
}

for (const frames of [4, 10, 34, 66]) it(`reads each of ${frames} MPEG headers once for retained metadata`, async () => {
  const result = await run(frames, ["-show_entries", "stream=sample_rate"]);
  // Recorded FFprobe 5.1.4 sample-rate expectation for this MPEG header.
  expect(result.output.streams).toEqual([{ sample_rate: "48000" }]);
  expect(result.headers).toEqual(Array.from({ length: frames }, (_, index) => result.start + index * 384));
  // Sniffing, the bounded Info descriptor and ID3v1 detection, not frame payloads.
  expect(result.body.every(length => length <= 192)).toBe(true);
});

it("preserves gapless timing and tags without requesting packet records", async () => {
  const { output } = await run(4, ["-show_entries", "stream=start_pts,start_time,duration_ts,duration,bit_rate:format_tags=title,encoder"]);
  expect(output.streams).toEqual([{ start_pts: 324870, start_time: "0.023021", duration_ts: 1016064, duration: "0.072000", bit_rate: "128000" }]);
  expect(output.format.tags).toEqual({ title: "retained MP3", encoder: "Lavf" });
});

it("preserves requested packet/frame counts and gapless records", async () => {
  const { output } = await run(4, ["-count_packets", "-count_frames", "-show_entries",
    "stream=nb_read_packets,nb_read_frames:packet=side_data_list:frame=nb_samples"]);
  expect(output.streams).toEqual([{ nb_read_frames: "3", nb_read_packets: "3" }]);
  expect(output.packets_and_frames.filter((row: { type: string }) => row.type === "frame").map((row: { nb_samples: number }) => row.nb_samples)).toEqual([47, 1152, 1105]);
  expect(output.packets_and_frames[0].side_data_list[0]).toMatchObject({ skip_samples: 1105, discard_padding: 0 });
});

it("propagates cancellation during the MPEG header scan", async () => {
  await expect(run(66, ["-show_entries", "stream=sample_rate"], 10)).rejects.toThrow("cancelled MPEG scan");
});
