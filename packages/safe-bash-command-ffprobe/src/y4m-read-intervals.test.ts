import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// FFprobe 5.1.4 WASM receipts, with the Y4M seek rule also present in n7.0.2:
// rescale to the nearest frame tick, subtract one, then clamp to zero.
const input = Buffer.from(
  "595556344d504547322057342048322046353a322049702041313a3120433432306a7065670a" +
  "4652414d450a031425364758697a8b9cadbe4652414d450a2031425364758697a8b9cadb" +
  "4652414d450a3d4e5f708192a3b4c5d6e7f84652414d450a5a6b7c8d9eafc0d1e2f30415" +
  "4652414d450a778899aabbccddeeff102132", "hex"
);

for (const section of ["packet", "frame"] as const) {
  for (const [interval, ticks] of [
    ["0.4%+#2", [0, 1]], ["1.2%+#2", [2, 3]], ["0%+#2", [0, 1]],
    ["0.4%+0.6", [0, 1]], ["1.2%+0.4", [2]], ["0%+0.6", [0, 1]],
    ["%+#2", [0, 1]], ["%", [0, 1, 2, 3, 4]],
    ["0.599999%+#1", [0]], ["0.6%+#1", [1]], ["0.600001%+#1", [1]],
    ["1.2%+#1,0.4%+#1,0.4%+#1", [2, 0, 0]]
  ] as const) it(`selects Y4M ${section} records and counts for ${interval}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stdout = "", stderr = "";
    const fields = section === "packet"
      ? "stream_index,pts,pts_time,dts,dts_time,duration,duration_time,size,pos"
      : "stream_index,pts,pts_time,pkt_dts,pkt_dts_time,duration,duration_time,pkt_size,pkt_pos";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-v", "error", "-f", "yuv4mpegpipe",
        "-read_intervals", interval, "-count_frames", "-count_packets", `-show_${section}s`,
        "-show_entries", `${section}=${fields}:stream=index,time_base,r_frame_rate,nb_read_frames,nb_read_packets`,
        "-of", "json", "/in"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual({
      programs: [], stream_groups: [],
      [`${section}s`]: ticks.map(pts => ({
        stream_index: 0, pts, pts_time: (pts * 2 / 5).toFixed(6), duration: 1, duration_time: "0.400000",
        ...(section === "packet"
          ? { dts: pts, dts_time: (pts * 2 / 5).toFixed(6), size: "12", pos: String(44 + pts * 18) }
          : { pkt_dts: pts, pkt_dts_time: (pts * 2 / 5).toFixed(6), pkt_size: "12", pkt_pos: String(44 + pts * 18) })
      })),
      streams: [{ index: 0, time_base: "2/5", r_frame_rate: "5/2",
        nb_read_frames: String(ticks.length), nb_read_packets: String(ticks.length) }]
    });
  });
}
