import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

it("reports integer FLV MP3 packet durations without accumulating timestamp rounding", async () => {
  const bytes = readFileSync(new URL("./fixtures/mp4-ast/mp3.flv", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  let output = "", diagnostic = "";
  try {
    await writeFuseFile(fs, "/in.flv", bytes);
    const result = await createFfprobeCommand({ limits: {
      maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
    } }).execute({
      command: "ffprobe", ...createCommandArguments([
        "-v", "error", "-select_streams", "a", "-show_entries",
        "packet=pts,dts,duration,duration_time:stream=time_base", "-of", "json", "/in.flv"
      ]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    const { packets, streams } = JSON.parse(output);
    // Recorded FFprobe 5.1.4; the parser tests retain the complete timestamp sequence.
    expect(packets).toHaveLength(78);
    for (const packet of packets) {
      expect(packet.duration).toBe(26);
      expect(packet.duration_time).toBe("0.026000");
      expect(packet.pts).toBe(packet.dts);
    }
    expect(packets[5]).toMatchObject({ pts: 131, dts: 131 });
    expect(packets[77]).toMatchObject({ pts: 2011, dts: 2011 });
    expect(streams).toEqual([{ time_base: "1/1000" }]);
  } finally { await fs.destroy(); }
});
