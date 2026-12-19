import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

for (const target of ["pipe:0", "-", "/input.y4m"]) {
  it(`preserves Linux Y4M stream duration and counted packets through ${target}`, async () => {
    const input = Buffer.concat([
      Buffer.from("YUV4MPEG2 W4 H2 F30000:1001 Ip A1:1 C420jpeg\n"),
      ...[0, 1, 2, 3].flatMap(frame => [Buffer.from("FRAME Xabc=123\n"), Buffer.alloc(12, frame)])
    ]);
    const args = ["-v", "error", "-count_packets", "-show_entries",
      "stream=duration_ts,duration,nb_read_packets", "-of", "json", target];
    const fs = createMemoryFuseFileSystem();
    let output = "";
    try {
      await writeFuseFile(fs, "/input.y4m", input);
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {
          for (let offset = 0; offset < input.length; offset += 7) yield input.subarray(offset, offset + 7);
        })(),
        stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } }
      });
      expect(result.exitCode).toBe(0);
      for (const probe of [JSON.parse(output), JSON.parse(evalSyncFfprobe(input, args, () => input)!)]) {
        expect(probe.streams).toEqual([{ nb_read_packets: "4", ...(target === "/input.y4m"
          ? { duration_ts: 6, duration: "0.200200" }
          : { duration_ts: -4, duration: "-0.133467" }) }]);
      }
    } finally {
      await fs.destroy();
    }
  });
}
