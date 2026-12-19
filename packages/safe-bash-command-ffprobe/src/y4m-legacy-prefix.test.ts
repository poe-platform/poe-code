import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

it("probes both legacy 422P10 packets as eight-bit 422", async () => {
  const bytes = Buffer.from("595556344d50454732205733204833204632353a312049702041313a31205859534353533d3432325031300a4652414d450a8080808080808080808080808080808080808080804652414d450a818181818181818181818181818181818181818181", "hex");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.y4m", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxMemoryBytes: 1048576, maxCpuMs: 1000, maxInputBytes: bytes.length, maxOutputBytes: 2048
    } }).execute({
      command: "ffprobe",
      ...createCommandArguments(["-v", "error", "-count_packets", "-show_entries",
        "stream=pix_fmt,width,height,nb_read_packets:packet=pos,size", "-of", "json", "/in.y4m"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual({
      streams: [{ pix_fmt: "yuv422p", width: 3, height: 3, nb_read_packets: "2" }],
      packets: [{ pos: "50", size: "21" }, { pos: "77", size: "21" }],
      programs: [], stream_groups: []
    });
  } finally {
    await fs.destroy();
  }
});
