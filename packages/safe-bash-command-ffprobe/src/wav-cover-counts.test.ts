import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// FFprobe 5.1.4: 800 PCM samples at 8 kHz and one 16x8 JPEG APIC picture.
const input = readFileSync(new URL("./fixtures/wav-jpeg-cover.wav", import.meta.url));
const picture = input.subarray(36, 354);
const audio = input.subarray(354);
// ID3v2.3 TIT2 containing "Title", with no artwork.
const title = Buffer.from("494433201a0000004944330300000000001054495432000000060000005469746c65", "hex");

for (const afterData of [false, true]) for (const explicit of [false, true]) {
  for (const switches of [["-count_packets"], ["-count_frames"], ["-count_packets", "-count_frames"]]) {
    for (const cover of [false, true]) {
      it(`counts WAV artwork: cover=${cover}, afterData=${afterData}, forced=${explicit}, ${switches.join(" ")}`, async () => {
        const chunk = cover ? picture : title;
        const bytes = Buffer.concat([input.subarray(0, 36), ...(afterData ? [audio, chunk] : [chunk, audio])]);
        bytes.writeUInt32LE(bytes.length - 8, 4);
        const args = ["-v", "error", ...(explicit ? ["-f", "wav"] : []), "-select_streams", "v", ...switches,
          "-show_entries", "stream=index,nb_read_packets,nb_read_frames", "-of", "json", "/in.wav"];
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, "/in.wav", bytes);
          let output = "", diagnostic = "";
          const result = await createFfprobeCommand({ limits: {
            maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8 * 1024 * 1024
          } }).execute({
            command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
            signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() {} },
            stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
          });
          expect(result.exitCode, diagnostic).toBe(0);
          expect(JSON.parse(output)).toEqual({ programs: [], stream_groups: [], streams: cover ? [{ index: 1,
            ...(switches.includes("-count_packets") ? { nb_read_packets: "1" } : {}),
            ...(switches.includes("-count_frames") ? { nb_read_frames: "1" } : {})
          }] : [] });
        } finally { await fs.destroy(); }
      });
    }
  }
}

it("keeps PCM counts and synchronous artwork counts", () => {
  const args = ["-v", "error", "-count_packets", "-count_frames", "-show_entries",
    "stream=index,nb_read_packets,nb_read_frames", "-of", "json", "/in.wav"];
  expect(JSON.parse(evalSyncFfprobe(undefined, args, () => input)!)).toEqual({ programs: [], stream_groups: [], streams: [
    { index: 0, nb_read_packets: "2", nb_read_frames: "2" },
    { index: 1, nb_read_packets: "1", nb_read_frames: "1" }
  ] });
});
