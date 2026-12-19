import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

afterEach(() => vi.restoreAllMocks());

for (const input of ["/in.au", "pipe:0"]) for (const maxCpuMs of [2, 3]) {
  it(`enforces elapsed AU packet CPU budget ${maxCpuMs} ms through ${input}`, async () => {
    const bytes = Buffer.alloc(40);
    [0x2e736e64, 24, 16, 23, 8000, 1].forEach((value, index) => bytes.writeUInt32BE(value, index * 4));
    const fs = createMemoryFuseFileSystem();
    let now = 1000000, stdout = "", stderr = "";
    await writeFuseFile(fs, "/in.au", bytes);
    const read = fs.read.bind(fs);
    vi.spyOn(fs, "read").mockImplementation((...args) => { now = 1000003; return read(...args); });
    vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const result = await createFfprobeCommand({ limits: { maxCpuMs } }).execute({
        command: "ffprobe", ...createCommandArguments(["-v", "error", "-show_entries",
          "packet=pts,dts,size,pos,duration", "-of", "json", input]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          for (let i = 0; i < bytes.length; i += 7) { now = 1000003; yield bytes.subarray(i, i + 7); }
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode).toBe(maxCpuMs === 2 ? 1 : 0);
      if (maxCpuMs === 2) { expect(stdout).toBe(""); expect(stderr).toContain("maxCpuMs"); }
      else {
        expect(stderr).toBe("");
        expect(JSON.parse(stdout)).toEqual({ packets: [{ pts: 0, dts: 0, duration: 32, size: "16", pos: "24" }] });
      }
    } finally { await fs.destroy(); }
  });
}
