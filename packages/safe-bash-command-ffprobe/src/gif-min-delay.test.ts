import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe, type MediaCommandsOptions } from "./media.js";

// Three 2×2 GIF frames with a NETSCAPE loop extension and authored delays 1, 2, 5.
const gif = Buffer.from("47494638396102000200800000ff000000ff0021ff0b4e45545343415045322e30030102000021f90404010000002c0000000002000200000204044330050021f90404020000002c00000000020002000002040cc110050021f90404050000002c000000000200020000020404433005003b", "hex");
const limits = { maxInputBytes: 4096, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000, maxFrames: 0 };

async function run(args: string[], bytes = gif, options: MediaCommandsOptions = { limits }) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.gif", bytes);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand(options).execute({
    command: "ffprobe", ...createCommandArguments(args),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

for (const explicit of [false, true]) {
  for (const [minimum, delays] of [[1, [1, 2, 5]], [5, [3, 4, 7]], [0, [0, 1, 2]], [6000, [0, 3, 7]]] as const) {
    for (const section of ["packet=pts,dts,duration", "frame=pts,duration,width,height", "stream=nb_read_packets,nb_read_frames"]) {
      it(`preserves GIF parser timing: minimum=${minimum}, explicit=${explicit}, ${section}`, async () => {
        const bytes = Buffer.from(gif);
        [42, 67, 92].forEach((offset, index) => bytes.writeUInt16LE(delays[index]!, offset));
        const args = ["-v", "error", ...(explicit ? ["-f", "gif"] : []), "-min_delay", String(minimum),
          ...(section.startsWith("stream=") ? ["-count_packets", "-count_frames"] : []),
          "-show_entries", section, "-of", "json", "/in.gif"];
        const result = await run(args, bytes);
        expect(result.exitCode, result.stderr).toBe(0);
        // FFmpeg n7.0.2 gif_parser.c keeps nonzero delays; only zero becomes 10.
        let pts = 0;
        const packets = delays.map(delay => {
          const packet = { pts, dts: pts, duration: delay || 10 };
          pts += packet.duration;
          return packet;
        });
        const expected = section.startsWith("packet=") ? { packets }
          : section.startsWith("frame=") ? { frames: packets.map(({ pts, duration }) => ({ pts, duration, width: 2, height: 2 })) }
            : { streams: [{ nb_read_packets: "3", nb_read_frames: "3" }] };
        expect(JSON.parse(result.stdout)).toMatchObject(expected);
      });
    }
  }
}

it.each(["-1", "6001", "1.5", "NaN", "Infinity", "", " ", "abc"])("rejects invalid GIF minimum delay %j", async value => {
  const result = await run(["-min_delay", value, "/in.gif"]);
  expect(result).toEqual({ exitCode: 1, stdout: "", stderr: "ffprobe: -min_delay requires an integer from 0 to 6000\n" });
});

it("requires a GIF minimum delay value", async () => {
  expect(await run(["-min_delay"])).toEqual({ exitCode: 1, stdout: "", stderr: "ffprobe: Missing value for -min_delay\n" });
});

it("accepts the GIF input option in synchronous probing", () => {
  const result = evalSyncFfprobe(undefined, ["-min_delay", "5", "-show_entries", "packet=duration", "-of", "json", "/in.gif"], () => gif);
  expect(result).toBeDefined();
  expect(JSON.parse(result!)).toEqual({ packets: [{ duration: 1 }, { duration: 2 }, { duration: 5 }] });
});

it.each(Object.entries({ maxInputBytes: gif.length - 1, maxOutputBytes: 1, maxMemoryBytes: 1 }))(
  "keeps the GIF %s limit with -min_delay", async (limit, value) => {
    const result = await run(["-min_delay", "1", "-show_packets", "-show_frames", "-of", "json", "/in.gif"], gif,
      { limits: { ...limits, [limit]: value } });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(limit);
    expect(result.stdout).toBe("");
  }
);

it("keeps the GIF CPU limit with -min_delay", async () => {
  await expect(run(["-min_delay", "1", "/in.gif"], gif, { limits: { ...limits, maxCpuMs: -1 } })).rejects.toThrow("maxCpuMs");
});
