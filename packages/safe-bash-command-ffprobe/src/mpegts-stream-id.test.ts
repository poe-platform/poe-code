import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createSyntheticMp4, parseMp4, serializeMpegTs } from "@poe-code/mp4-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const bytes = serializeMpegTs(parseMp4(createSyntheticMp4({
  width: 16, height: 16, fps: 10, frameCount: 2, includeAudio: false
})));

// Upstream FFprobe 8.0.1: first packet has PES stream ID 224, final packet has none.
for (const target of ["/input.ts", "-"]) it.each([
  { selection: "packet=pts:packet_side_data", sideData: { side_data_type: "MPEGTS Stream ID", id: 224 } },
  { selection: "packet=pts:packet_side_data=id", sideData: { id: 224 } },
  { selection: "packet=pts", sideData: {} }
])(`reports MPEG-TS packet side data with $selection from ${target}`, async ({ selection, sideData }) => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.ts", bytes);
    const args = ["-v", "error", "-show_entries", selection, "-of", "json", target];
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { if (target === "-") yield bytes; } },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    const expected = { packets: [{ pts: 126000, side_data_list: [sideData] }, { pts: 135000 }] };
    expect(JSON.parse(output)).toEqual(expected);
    expect(JSON.parse(evalSyncFfprobe(target === "-" ? bytes : undefined, args, () => bytes)!)).toEqual(expected);
  } finally {
    await fs.destroy();
  }
});
