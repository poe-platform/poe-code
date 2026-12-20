import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe, type MediaCommandsOptions } from "./media.js";

// NETSCAPE2.0 total iteration count 2; red, green, red images with delays 4, 5, 6.
const gif = Buffer.from("47494638396102000200800000ff000000ff0021ff0b4e45545343415045322e30030102000021f90404040000002c0000000002000200000204044330050021f90404050000002c00000000020002000002040cc110050021f90404060000002c000000000200020000020404433005003b", "hex");
const limits = { maxInputBytes: 4096, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000 };
async function run(args: string[], bytes = gif, options: MediaCommandsOptions = { limits }, stdin = false, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.gif", bytes);
    let stdout = "", stderr = "";
    const reads: { offset: bigint; length: number }[] = [];
    const read = fs.read.bind(fs);
    fs.read = async (ino, fh, offset, length, context) => {
      reads.push({ offset, length });
      return read(ino, fh, offset, length, context);
    };
    const result = await createFfprobeCommand(options).execute({
      command: "ffprobe", ...createCommandArguments([...args, stdin ? "pipe:0" : "/in.gif"]),
      cwd: "/", env: {}, fs, signal,
      stdin: { async *[Symbol.asyncIterator]() { if (stdin) yield bytes; } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    return { exitCode: result.exitCode, stdout, stderr, reads };
  } finally { await fs.destroy(); }
}

for (const explicit of [false, true]) for (const ignore of ["0", "1"]) {
  for (const section of ["packet=pts,dts,duration", "frame=pts,duration,width,height", "stream=nb_read_packets,nb_read_frames"]) {
    it(`honors GIF loops: explicit=${explicit}, ignore=${ignore}, ${section}`, async () => {
      const result = await run(["-v", "error", ...(explicit ? ["-f", "gif"] : []), "-ignore_loop", ignore,
        ...(section.startsWith("stream=") ? ["-count_packets", "-count_frames"] : []),
        "-show_entries", section, "-of", "json"]);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      const durations = ignore === "1" ? [4, 5, 6] : [4, 5, 6, 4, 5, 6];
      let pts = 0;
      const rows = durations.map(duration => { const row = { pts, duration }; pts += duration; return row; });
      const output = JSON.parse(result.stdout);
      if (section.startsWith("packet=")) expect(output.packets).toEqual(rows.map(row => ({ ...row, dts: row.pts })));
      else if (section.startsWith("frame=")) expect(output.frames).toEqual(rows.map(row => ({ ...row, width: 2, height: 2 })));
      else expect(output.streams).toEqual([{ nb_read_packets: String(rows.length), nb_read_frames: String(rows.length) }]);
    });
  }
}

it.each(["-1", "2", "1.5", "", "maybe"])("rejects invalid GIF loop boolean %j", async value => {
  const result = await run(["-ignore_loop", value]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("-ignore_loop requires");
});
it("requires a GIF loop value", async () => {
  const result = await run(["-ignore_loop"]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("-ignore_loop requires");
});
it("keeps one-pass synchronous probing and defers looping to the seekable executor", () => {
  const args = ["-show_entries", "frame=pts", "-of", "json", "/in.gif"];
  expect(JSON.parse(evalSyncFfprobe(undefined, ["-ignore_loop", "1", ...args], () => gif)!).frames).toHaveLength(3);
  expect(evalSyncFfprobe(undefined, ["-ignore_loop", "0", ...args], () => gif)).toBeUndefined();
});

it.each(["false", "no", "off", "TRUE", "yes", "on"])("accepts GIF loop boolean %s", async value => {
  const result = await run(["-ignore_loop", value, "-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "json"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).streams).toEqual([{ nb_read_frames: ["false", "no", "off"].includes(value) ? "6" : "3" }]);
});

it("reads stdin only once even when the GIF requests repeated playback", async () => {
  const result = await run(["-ignore_loop", "0", "-show_entries", "frame=pts", "-of", "json"], gif, { limits }, true);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).frames).toEqual([{ pts: 0 }, { pts: 4 }, { pts: 9 }]);
});

it.each(["absent", "one"])("reads one pass with %s loop metadata", async kind => {
  const bytes = kind === "absent" ? Buffer.concat([gif.subarray(0, 19), gif.subarray(38)]) : Buffer.from(gif);
  if (kind === "one") bytes.writeUInt16LE(1, 35);
  const result = await run(["-ignore_loop", "0", "-show_entries", "frame=pts", "-of", "json"], bytes);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).frames).toEqual([{ pts: 0 }, { pts: 4 }, { pts: 9 }]);
});

it("keeps the authored delay and zero-delay fallback on every pass", async () => {
  const bytes = Buffer.from(gif);
  bytes.writeUInt16LE(0, 42); bytes.writeUInt16LE(1, 67);
  const result = await run(["-ignore_loop", "0", "-show_entries", "frame=pts,duration", "-of", "json"], bytes);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).frames).toEqual([
    { pts: 0, duration: 10 }, { pts: 10, duration: 1 }, { pts: 11, duration: 6 },
    { pts: 17, duration: 10 }, { pts: 27, duration: 1 }, { pts: 28, duration: 6 }
  ]);
});

it.each(Object.entries({ maxInputBytes: gif.length - 1, maxOutputBytes: 1, maxMemoryBytes: 1, maxFrames: 4, maxSamplesPerTrack: 4 }))(
  "keeps the %s limit across repeated GIF passes", async (limit, value) => {
    const result = await run(["-ignore_loop", "0", "-show_frames", "-of", "json"], gif, { limits: { ...limits, [limit]: value } });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(limit);
  });

it.each([false, true])("bounds infinite GIF loops for count-only=%s", async countOnly => {
  const bytes = Buffer.from(gif); bytes.writeUInt16LE(0, 35);
  const result = await run(["-ignore_loop", "0", ...(countOnly ? ["-count_frames", "-show_streams"] : ["-show_packets"]), "-of", "json"],
    bytes, { limits: { ...limits, maxFrames: 7 } });
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("maxFrames");
});

it("keeps the CPU limit during GIF probing", async () => {
  await expect(run(["-ignore_loop", "0", "-show_frames"], gif, { limits: { ...limits, maxCpuMs: -1 } })).rejects.toThrow("maxCpuMs");
});

it("seeks through repeated GIFs with bounded reads and memory", async () => {
  // A large comment makes the source exceed the read window without changing images.
  const comment = Buffer.concat([Buffer.from([0x21, 0xfe]), ...Array.from({ length: 64 }, () => Buffer.concat([Buffer.from([255]), Buffer.alloc(255, 65)])), Buffer.from([0])]);
  const bytes = Buffer.concat([gif.subarray(0, 38), comment, gif.subarray(38)]);
  bytes.writeUInt16LE(100, 35);
  let peak = 0;
  const result = await run(["-ignore_loop", "0", "-count_packets", "-count_frames", "-show_entries", "stream=nb_read_packets,nb_read_frames", "-of", "json"], bytes,
    { limits: { ...limits, maxInputBytes: bytes.length, maxMemoryBytes: 65536 }, onMetrics: stats => { peak = stats.peakMemoryBytes; } });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).streams).toEqual([{ nb_read_packets: "300", nb_read_frames: "300" }]);
  expect(peak).toBeLessThan(65536);
  expect(Math.max(...result.reads.map(read => read.length))).toBeLessThanOrEqual(4096);
  expect(result.reads.filter((read, index) => index && read.offset < result.reads[index - 1]!.offset).length).toBeGreaterThanOrEqual(100);
});

it("keeps packet data and decoded image positions aligned on every pass", async () => {
  const result = await run(["-ignore_loop", "0", "-show_data_hash", "sha256", "-show_entries", "packet=pts,pos,size,data_hash:frame=pts,pkt_pos,pkt_size,key_frame", "-of", "json"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const rows = JSON.parse(result.stdout).packets_and_frames;
  const packets = rows.filter((row: { type: string }) => row.type === "packet");
  const frames = rows.filter((row: { type: string }) => row.type === "frame");
  expect(frames.map((row: { pts: number; pkt_pos: string; pkt_size: string; key_frame: number }) => [row.pts, row.pkt_pos, row.pkt_size, row.key_frame])).toEqual([
    [0, "0", "63", 1], [4, "63", "25", 0], [9, "88", "26", 0],
    [15, "0", "63", 1], [19, "63", "25", 0], [24, "88", "26", 0]
  ]);
  const hashes = [gif.subarray(0, 63), gif.subarray(63, 88), gif.subarray(88)].map(bytes => `SHA256:${createHash("sha256").update(bytes).digest("hex")}`);
  expect(packets.map((row: { data_hash: string }) => row.data_hash)).toEqual([...hashes, ...hashes]);
});

it("hashes large GIF packets through the bounded source", async () => {
  const comment = Buffer.concat([Buffer.from([0x21, 0xfe]), ...Array.from({ length: 300 }, () => Buffer.concat([Buffer.from([255]), Buffer.alloc(255, 65)])), Buffer.from([0])]);
  const bytes = Buffer.concat([gif.subarray(0, 38), comment, gif.subarray(38)]);
  const result = await run(["-ignore_loop", "0", "-show_data_hash", "sha256", "-show_entries", "packet=data_hash", "-of", "json"], bytes,
    { limits: { ...limits, maxInputBytes: bytes.length, maxMemoryBytes: 262144 } });
  expect(result.exitCode, result.stderr).toBe(0);
  const hashes = [bytes.subarray(0, 63 + comment.length), gif.subarray(63, 88), gif.subarray(88)].map(bytes => ({ data_hash: `SHA256:${createHash("sha256").update(bytes).digest("hex")}` }));
  expect(JSON.parse(result.stdout).packets).toEqual([...hashes, ...hashes]);
  expect(Math.max(...result.reads.map(read => read.length))).toBeLessThanOrEqual(65536);
});

it("yields to cancellation while counting an infinite cached GIF", async () => {
  const bytes = Buffer.from(gif); bytes.writeUInt16LE(0, 35);
  const controller = new AbortController();
  const reason = new Error("GIF cancelled");
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await expect(run(["-ignore_loop", "0", "-count_frames", "-show_streams"], bytes, { limits }, false, controller.signal)).rejects.toBe(reason);
  } finally { clearTimeout(timer); }
});
