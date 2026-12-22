import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 7.0.2: 4,224 mono PCM samples at 8 kHz, in nine packets.
const input = Buffer.concat([
  Buffer.from("524946462421000057415645666d74201000000001000100401f0000803e0000020010006461746100210000", "hex"),
  Buffer.from(Array.from({ length: 8448 }, (_, index) => index % 256))
]);
const packets = Array.from({ length: 9 }, (_, index) => ({
  codec_type: "audio", stream_index: 0,
  pts: index * 512, pts_time: (index * 0.064).toFixed(6),
  dts: index * 512, dts_time: (index * 0.064).toFixed(6),
  duration: index === 8 ? 128 : 512, duration_time: index === 8 ? "0.016000" : "0.064000",
  size: index === 8 ? "256" : "1024", pos: String(44 + index * 1024), flags: "K__"
}));

it.each([
  [["-show_entries", "packet=size", "-show_packets"], packets],
  [["-show_packets", "-show_entries", "packet=size"], packets.map(({ size }) => ({ size }))],
  [["-show_entries", "packet=size", "-show_entries", "packet=pts"], packets.map(({ size, pts }) => ({ size, pts }))],
  [["-show_entries", "packet=size", "-show_packets", "-show_entries", "packet=pts"], packets.map(({ pts }) => ({ pts }))]
])("applies packet selections in argument order: %j", async (options, expected) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in", input);
  const args = ["-v", "error", "-of", "json", ...options, "/in"];
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  expect(diagnostic).toBe("");
  expect(JSON.parse(output)).toEqual({ packets: expected });
});

it("honors a later packet flag in synchronous execution", () => {
  const output = evalSyncFfprobe(undefined, ["-of", "json", "-show_entries", "packet=size", "-show_packets", "/in"], () => input);
  expect(JSON.parse(output!)).toEqual({ packets });
});
