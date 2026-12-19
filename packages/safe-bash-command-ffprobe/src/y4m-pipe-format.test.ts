import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const input = Buffer.concat([
  Buffer.from("YUV4MPEG2 W4 H2 F25:1 Ip A1:1 C420jpeg\n"),
  ...[0, 1, 2, 3].flatMap(frame => [Buffer.from("FRAME\n"),
    Buffer.from(Array.from({ length: 12 }, (_, pixel) => frame + pixel))])
]);
for (const target of ["pipe:0", "-", "/input.y4m"]) {
  it(`preserves Y4M format seekability and packet counts through ${target}`, async () => {
    const args = ["-v", "error", "-count_packets", "-show_entries",
      "format=size,bit_rate,duration,start_time:stream=nb_read_packets", "-of", "json", target];
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.y4m", input);
    let output = "";
    try {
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
        expect(probe.format).toEqual(target === "/input.y4m"
          ? { start_time: "0.000000", size: "111", duration: "0.160000", bit_rate: "5550" }
          : { start_time: "0.000000" });
        expect(probe.streams).toEqual([{ nb_read_packets: "4" }]);
      }
    } finally {
      await fs.destroy();
    }
  });
}
