import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Recorded FFprobe result: 17 PCM16BE samples, seven SSND offset bytes and a pad.
const short = Buffer.from("464f524d0000005841494646434f4d4d000000120001000000110010400bfa0000000000000053534e44000000310000000700000000000102030405060d2c4b6a89a8c7e60524436281a0bfdefd1c3b5a7998b7d6f51433527190afceed0c00", "hex");
const data = "\n00000000: 0524 4362 81a0 bfde fd1c 3b5a 7998 b7d6  .$Cb......;Zy...\n00000010: f514 3352 7190 afce ed0c                 ..3Rq.....\n";
const dataHash = "SHA256:a6f668c47cbaa7534aba474282ffce44bcc8343de9cb4f160cbe0d3c231dab62";

afterEach(() => vi.restoreAllMocks());

async function probe(bytes: Uint8Array, interval: string, args: string[] = [], limits = {}, elapsed = 0) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.aiff", bytes);
  let stdout = "", stderr = "", now = 1000000;
  if (elapsed) {
    const read = fs.read.bind(fs);
    vi.spyOn(fs, "read").mockImplementation((...input) => { now = 1000000 + elapsed; return read(...input); });
    vi.spyOn(Date, "now").mockImplementation(() => now);
  }
  try {
    const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxMemoryBytes: 1048576, ...limits } }).execute({
      command: "ffprobe", ...createCommandArguments(["-v", "error", "-read_intervals", interval,
        "-of", "json", ...args, "/in.aiff"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const explicit of [false, true]) for (const mode of ["data", "hash", "both"]) {
  it(`reads the selected AIFF bytes (${mode}, explicit=${explicit})`, async () => {
    const result = await probe(short, "0.0005%+#1", [
      ...(explicit ? ["-f", "aiff"] : []), ...(mode !== "hash" ? ["-show_data"] : []),
      ...(mode !== "data" ? ["-show_data_hash", "sha256"] : []),
      "-show_entries", "packet=pts,pos,size,data,data_hash"
    ], { maxOutputBytes: 4096 });
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ packets: [{ pts: 4, pos: "69", size: "26",
      ...(mode !== "hash" ? { data } : {}), ...(mode !== "data" ? { data_hash: dataHash } : {}) }] });
  });
}

for (const [bits, channels] of [[16, 1], [24, 2]] as const) {
  for (const [interval, starts] of [
    ["0.0005%+#1", [4]],
    ["0.0005%+0.000125", [4]],
    ["0.0005%+#1,0%+#1,0.0005%+#1", [4, 0, 4]],
    ["0.624875%+#1", [4999]],
    ["0.625%+#1", []]
  ] as const) it(`preserves ${bits}-bit ${channels}-channel payload spans for ${interval}`, async () => {
    const width = bits / 8 * channels;
    const bytes = Buffer.alloc(62 + 5000 * width);
    short.copy(bytes, 0, 0, 61);
    bytes.writeUInt32BE(bytes.length - 8, 4);
    bytes.writeUInt16BE(channels, 20);
    bytes.writeUInt32BE(5000, 22);
    bytes.writeUInt16BE(bits, 26);
    bytes.writeUInt32BE(15 + 5000 * width, 42);
    for (let i = 0; i < 5000 * width; i++) bytes[61 + i] = (i * 31 + 13) % 256;
    const result = await probe(bytes, interval, ["-show_data", "-show_data_hash", "sha256",
      "-show_entries", "packet=pts,pos,size,data,data_hash"]);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const packets = JSON.parse(result.stdout).packets;
    expect(packets).toHaveLength(starts.length);
    for (const [index, pts] of starts.entries()) {
      const pos = 61 + pts * width;
      const size = Math.min(Math.floor(4096 / width), 5000 - pts) * width;
      const payload = bytes.subarray(pos, pos + size);
      const packet = packets[index];
      expect(packet).toMatchObject({ pts, pos: String(pos), size: String(size),
        data_hash: "SHA256:" + createHash("sha256").update(payload).digest("hex") });
      const hex = packet.data.split("\n").filter(Boolean).map((row: string) => row.slice(10, 50).split(" ").join("")).join("");
      expect(Buffer.from(hex, "hex")).toEqual(payload);
    }
  });
}

for (const [limit, value, elapsed] of [["maxInputBytes", short.length - 1, 0], ["maxOutputBytes", 64, 0], ["maxCpuMs", 2, 3]] as const) {
  it(`enforces ${limit} for AIFF seek payload output`, async () => {
    const result = await probe(short, "0.0005%+#1", ["-show_data", "-show_data_hash", "sha256", "-show_packets"], { [limit]: value }, elapsed);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(limit);
  });
}
