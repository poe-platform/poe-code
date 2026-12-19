import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

for (const rate of ["0:1001", "30000:0", "0:2", "30:0", "-1:2", "30:-1", "", "0:0", "50:2", "30000:1001"]) {
  for (const target of ["/in.y4m", "pipe:0"]) {
    it(`reports Y4M rate ${rate || "omitted"} and packet timing through ${target}`, async () => {
      const input = Buffer.concat([
        Buffer.from(`YUV4MPEG2 W4 H2${rate ? ` F${rate}` : ""} Ip A1:1 C420jpeg\n`),
        ...[0, 12].flatMap(start => [Buffer.from("FRAME\n"),
          Buffer.from(Array.from({ length: 12 }, (_, index) => start + index))])
      ]);
      const args = ["-v", "error", "-show_entries",
        "stream=time_base,avg_frame_rate,r_frame_rate:packet=pts,pts_time,duration,duration_time",
        "-of", "json", target];
      const fs = createMemoryFuseFileSystem();
      let output = "", diagnostic = "";
      try {
        if (target === "/in.y4m") await writeFuseFile(fs, target, input);
        const result = await createFfprobeCommand({ limits: {
          maxMemoryBytes: 1048576, maxInputBytes: input.length, maxCpuMs: 1000, maxOutputBytes: 2048
        } }).execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: (async function* () { if (target === "pipe:0") yield input; })(),
          stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
        });
        expect(result.exitCode, diagnostic).toBe(0);
        expect(diagnostic).toBe("");
        const fractional = rate === "30000:1001";
        const frameRate = fractional ? "30000/1001" : "25/1";
        const duration = fractional ? "0.033367" : "0.040000";
        expect(JSON.parse(output)).toEqual({
          programs: [], stream_groups: [],
          streams: [{ time_base: fractional ? "1001/30000" : "1/25",
            avg_frame_rate: frameRate, r_frame_rate: frameRate }],
          packets: [
            { pts: 0, pts_time: "0.000000", duration: 1, duration_time: duration },
            { pts: 1, pts_time: duration, duration: 1, duration_time: duration }
          ]
        });
      } finally {
        await fs.destroy();
      }
    });
  }
}
