import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Three 2×2 frames, a NETSCAPE loop extension, and authored delays 5, 14, 4.
const gif = Buffer.from("47494638396102000200800000ff000000ff0021ff0b4e45545343415045322e30030102000021f90404050000002c0000000002000200000204044330050021f904040e0000002c00000000020002000002040cc110050021f90404040000002c000000000200020000020404433005003b", "hex");

async function run(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.gif", gif);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand({ limits: {
    maxInputBytes: 4096, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000, maxFrames: 3
  } }).execute({
    command: "ffprobe", ...createCommandArguments(args),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

for (const explicit of [false, true]) {
  for (const section of ["packet=pts,dts,duration", "frame=pts,duration,width,height", "stream=nb_read_packets,nb_read_frames"]) {
    it(`preserves GIF parser timing above the maximum: explicit=${explicit}, ${section}`, async () => {
      const result = await run(["-v", "error", ...(explicit ? ["-f", "gif"] : []), "-max_gif_delay", "7",
        ...(section.startsWith("stream=") ? ["-count_packets", "-count_frames"] : []),
        "-show_entries", section, "-of", "json", "/in.gif"]);
      expect(result.exitCode, result.stderr).toBe(0);
      // FFmpeg n7.0.2 gif_parser.c retains nonzero authored delays.
      const packets = [{ pts: 0, dts: 0, duration: 5 }, { pts: 5, dts: 5, duration: 14 }, { pts: 19, dts: 19, duration: 4 }];
      const expected = section.startsWith("packet=") ? { packets }
        : section.startsWith("frame=") ? { frames: packets.map(({ pts, duration }) => ({ pts, duration, width: 2, height: 2 })) }
          : { streams: [{ nb_read_packets: "3", nb_read_frames: "3" }] };
      expect(JSON.parse(result.stdout)).toMatchObject(expected);
    });
  }
}

it.each(["0", "65535"])("accepts the GIF maximum delay boundary %s", async value => {
  const result = await run(["-max_gif_delay", value, "-show_entries", "packet=duration", "-of", "json", "/in.gif"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ packets: [{ duration: 5 }, { duration: 14 }, { duration: 4 }] });
});

it.each(["-1", "65536", "1.5", "NaN", "Infinity", "", " ", "abc"])("rejects invalid GIF maximum delay %j", async value => {
  expect(await run(["-max_gif_delay", value, "/in.gif"])).toEqual({
    exitCode: 1, stdout: "", stderr: "ffprobe: -max_gif_delay requires an integer from 0 to 65535\n"
  });
});

it("requires a GIF maximum delay value", async () => {
  expect(await run(["-max_gif_delay"])).toEqual({
    exitCode: 1, stdout: "", stderr: "ffprobe: Missing value for -max_gif_delay\n"
  });
});

it("accepts the maximum delay in synchronous probing", () => {
  const result = evalSyncFfprobe(undefined, ["-max_gif_delay", "7", "-show_entries", "packet=pts,duration", "-of", "json", "/in.gif"], () => gif);
  expect(result).toBeDefined();
  expect(JSON.parse(result!)).toEqual({ packets: [{ pts: 0, duration: 5 }, { pts: 5, duration: 14 }, { pts: 19, duration: 4 }] });
});
