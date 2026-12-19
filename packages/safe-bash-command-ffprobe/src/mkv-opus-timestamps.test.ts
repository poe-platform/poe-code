import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Compact recorded FFprobe 5.1.4 rows; OpusHead pre-skip is 312 at 48 kHz.
for (const [file, count] of [["opus-delay.webm", 51], ["opus-remux.mkv", 38]] as const) {
  it(`advances decoded Opus timestamps without changing packets in ${file}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/mp4-ast/${file}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, `/${file}`, bytes);
    for (const section of ["frame", "packet"] as const) {
      let output = "", diagnostic = "";
      const entries = section === "frame"
        ? "pts,pts_time,pkt_dts,pkt_dts_time,best_effort_timestamp,best_effort_timestamp_time"
        : "pts,pts_time,dts,dts_time";
      const result = await createFfprobeCommand({ limits: {
        maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments([
          "-v", "error", "-select_streams", "a", "-show_entries", `${section}=${entries}:${section}_side_data=`,
          "-of", "json", `/${file}`
        ]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      const rows = Array.from({ length: count }, (_, index) => {
        const pts = index === 0 ? (section === "frame" ? 0 : -7) : index * 20 - 6;
        const time = (pts / 1000).toFixed(6);
        return section === "frame"
          ? { pts, pts_time: time, pkt_dts: pts, pkt_dts_time: time,
            best_effort_timestamp: pts, best_effort_timestamp_time: time }
          : { pts, pts_time: time, dts: pts, dts_time: time };
      });
      // Packet side data is independent of the timestamps checked here.
      expect(JSON.parse(output)).toMatchObject({ [`${section}s`]: rows });
    }
  });
}
