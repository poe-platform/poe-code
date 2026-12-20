import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Three 2×2 GIF frames with authored delays 0, 1, 8 hundredths and a loop extension.
const gif = Buffer.from("47494638396102000200800000ff000000ff0021ff0b4e45545343415045322e30030102000021f90404000000002c0000000002000200000204044330050021f90404010000002c00000000020002000002040cc110050021f90404080000002c000000000200020000020404433005003b", "hex");

async function probe(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.gif", gif);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: [...args, "-of", "json", "/in.gif"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const explicit of [false, true]) {
  test(`bundled FFprobe separates GIF header and packet delays, explicit=${explicit}`, async () => {
    const result = await probe([...(explicit ? ["-f", "gif"] : []), "-default_delay", "6", "-count_packets", "-count_frames",
      "-show_entries", "packet=pts,dts,duration:frame=pts,width,height:stream=duration,nb_read_packets,nb_read_frames:format=duration"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), {
      packets_and_frames: [
        { type: "packet", pts: 0, dts: 0, duration: 10 },
        { type: "frame", pts: 0, width: 2, height: 2 },
        { type: "packet", pts: 10, dts: 10, duration: 1 },
        { type: "frame", pts: 10, width: 2, height: 2 },
        { type: "packet", pts: 11, dts: 11, duration: 8 },
        { type: "frame", pts: 11, width: 2, height: 2 }
      ],
      programs: [], stream_groups: [],
      streams: [{ duration: "0.150000", nb_read_frames: "3", nb_read_packets: "3" }],
      format: { duration: "0.150000" }
    });
  });
}

for (const [delay, duration] of [["0", "0.090000"], ["6000", "60.090000"]] as const) {
  test(`bundled FFprobe accepts GIF default delay boundary ${delay}`, async () => {
    const result = await probe(["-default_delay", delay, "-show_entries", "format=duration"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), { format: { duration } });
  });
}

for (const delay of ["-1", "6001"]) {
  test(`bundled FFprobe rejects GIF default delay outside bounds: ${delay}`, async () => {
    const result = await probe(["-default_delay", delay]);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("out of range [0 - 6000]"), result.stderr);
  });
}
