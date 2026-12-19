import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

afterEach(() => vi.restoreAllMocks());

for (const input of ["/in.y4m", "pipe:0"]) for (const maxCpuMs of [2, 3]) {
  it(`enforces elapsed Y4M packet CPU budget ${maxCpuMs} ms through ${input}`, async () => {
    const bytes = Buffer.from("595556344d50454732205734204832204632353a312049702041313a3120433432306a7065670a4652414d450a000102030405060708090a0b4652414d450a0102030405060708090a0b0c4652414d450a02030405060708090a0b0c0d4652414d450a030405060708090a0b0c0d0e", "hex");
    const fs = createMemoryFuseFileSystem();
    let now = 0, stdout = "", stderr = "";
    await writeFuseFile(fs, "/in.y4m", bytes);
    const read = fs.read.bind(fs);
    vi.spyOn(fs, "read").mockImplementation((...args) => { now = 3; return read(...args); });
    vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const result = await createFfprobeCommand({ limits: { maxCpuMs } }).execute({
        command: "ffprobe", ...createCommandArguments(["-v", "error", "-show_entries",
          "packet=pts,dts,size,pos,duration", "-of", "json", input]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          for (let i = 0; i < bytes.length; i += 7) { now = 3; yield bytes.subarray(i, i + 7); }
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode).toBe(maxCpuMs === 2 ? 1 : 0);
      if (maxCpuMs === 2) { expect(stdout).toBe(""); expect(stderr).toContain("maxCpuMs"); }
      else {
        expect(stderr).toBe("");
        expect(JSON.parse(stdout)).toEqual({ packets: [0, 1, 2, 3].map(i =>
          ({ pts: i, dts: i, duration: 1, size: "12", pos: String(45 + i * 18) })) });
      }
    } finally { await fs.destroy(); }
  });
}
