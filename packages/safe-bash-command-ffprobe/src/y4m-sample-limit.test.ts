import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

const bytes = Buffer.from("595556344d50454732205734204832204632353a312049702041313a3120433432306a7065670a4652414d450a000102030405060708090a0b4652414d450a0102030405060708090a0b0c4652414d450a02030405060708090a0b0c0d4652414d450a030405060708090a0b0c0d0e", "hex");

for (const input of ["/in.y4m", "pipe:0"]) {
  it(`enforces Y4M sample limits before writing packets from ${input}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      if (input !== "pipe:0") await writeFuseFile(fs, input, bytes);
      for (const maxSamplesPerTrack of [3, 4]) {
        let stdout = "", stderr = "";
        const args = ["-v", "error", "-show_entries", "packet=pts,dts,size,pos,duration", "-of", "json", input];
        const result = await createFfprobeCommand({ limits: { maxSamplesPerTrack } }).execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        if (maxSamplesPerTrack === 3) {
          expect(result.exitCode).toBe(1);
          expect(stderr).toContain("maxSamplesPerTrack");
          expect(stdout).toBe("");
        } else {
          expect(result.exitCode, stderr).toBe(0);
          expect(stderr).toBe("");
          expect(JSON.parse(stdout)).toEqual({ packets: [0, 1, 2, 3].map(pts => ({
            pts, dts: pts, duration: 1, size: "12", pos: String(45 + pts * 18)
          })) });
        }
      }
    } finally {
      await fs.destroy();
    }
  });
}
