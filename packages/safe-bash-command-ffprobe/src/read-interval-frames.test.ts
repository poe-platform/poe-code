import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Recorded ffprobe subsets from the checked-in MP4 fixtures. Packet limits
// apply before frame reordering; repeated intervals repeat decoded frames.
for (const [interval, times, layout = "h264-b-frames", selector = "", packetCount = times.length] of [
  ["%+#2", ["0.000000", "0.400000"]],
  ["%+#3", ["0.000000", "0.200000", "0.400000"]],
  ["0%+0.4", ["0.000000"]],
  ["0%+#2,0%+#1", ["0.000000", "0.400000", "0.000000"]],
  ["%+#0", []],
  ["%+#2", ["0.000000"], "packet-positions-interleaved", "a", 2],
] as const) for (const show of [true, false]) it(`inspects/counts interval frames ${interval} (${layout}, show=${show})`, async () => {
  const bytes = readFileSync(new URL(`./fixtures/mp4-ast/${layout}.mp4`, import.meta.url));
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/clip.mp4", bytes);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(["-v", "error", "-read_intervals", interval,
      "-count_frames", "-count_packets", ...(selector ? ["-select_streams", selector] : []), ...(show ? ["-show_frames"] : []), "-show_entries",
      `stream=nb_read_frames,nb_read_packets${show ? ":frame=pts_time,pkt_dts_time:frame_side_data=" : ""}`, "-of", "json", "/clip.mp4"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  const output = JSON.parse(stdout);
  expect(output.streams).toEqual([times.length ? { nb_read_frames: String(times.length), nb_read_packets: String(packetCount) } : {}]);
  if (show) expect(output.frames.map((frame: { pts_time: string }) => frame.pts_time)).toEqual(times);
  else expect(output.frames).toBeUndefined();
  if (show) expect(output.frames.map((frame: { pkt_dts_time?: string }) => frame.pkt_dts_time))
    .toEqual(times.map((time, index) => selector || interval === "%+#3" && index === 0 ? time : undefined));
  expect(await readFuseFile(fs, "/clip.mp4")).toEqual(new Uint8Array(bytes));
});
