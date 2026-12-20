import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// FFprobe 5.1.4 recordings: PCM16BE at 8 kHz, with a 4096-byte packet and a short tail.
function caf(channels: number, info: boolean) {
  const header = Buffer.from("636166660001000064657363000000000000002040bf4000000000006c70636d0000000000000002000000010000000100000010", "hex");
  header.writeUInt32BE(channels * 2, 36);
  header.writeUInt32BE(channels, 44);
  const dataHeader = Buffer.from("64617461000000000000101200000000", "hex");
  const pcm = Buffer.from(Array.from({ length: 4096 + 14 * channels }, (_, i) => i % 251));
  dataHeader.writeBigInt64BE(BigInt(pcm.length + 4), 4);
  return Buffer.concat([header, info ? Buffer.from("696e666f000000000000000400000000", "hex") : Buffer.alloc(0), dataHeader, pcm]);
}

async function probe(bytes: Uint8Array, target: string, explicit: boolean, limits = {}) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.caf", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxMemoryBytes: 1048576, maxOutputBytes: 32768, ...limits
    } }).execute({
      command: "ffprobe", ...createCommandArguments(["-v", "error", ...(explicit ? ["-f", "caf"] : []),
        "-show_data", "-show_entries", "packet=size,pos,data", "-of", "json", target]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        for (let offset = 0; offset < bytes.length; offset += 131) yield bytes.subarray(offset, offset + 131);
      } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const channels of [1, 2]) for (const info of [false, true]) {
  for (const target of ["/in.caf", "pipe:0"]) for (const explicit of [false, true]) {
    it(`dumps CAF PCM payload: channels=${channels}, info=${info}, ${target}, forced=${explicit}`, async () => {
      const bytes = caf(channels, info);
      const result = await probe(bytes, target, explicit);
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);
      const packets = JSON.parse(result.stdout).packets;
      expect(packets).toHaveLength(2);
      for (const [index, packet] of packets.entries()) {
        const pos = 68 + (info ? 16 : 0) + index * 4096;
        const size = index ? 14 * channels : 4096;
        expect(Object.keys(packet).sort()).toEqual(["data", "pos", "size"]);
        expect(packet).toMatchObject({ size: String(size), pos: String(pos) });
        const hex = packet.data.split("\n").filter(Boolean)
          .map((row: string) => row.slice(10, 50).split(" ").join("")).join("");
        expect(Buffer.from(hex, "hex")).toEqual(bytes.subarray(pos, pos + size));
      }
      expect(packets[0].data.startsWith("\n00000000: 0001 0203 0405 0607 0809 0a0b 0c0d 0e0f  ................\n")).toBe(true);
      expect(packets[1].data).toBe(channels === 1
        ? "\n00000000: 5051 5253 5455 5657 5859 5a5b 5c5d       PQRSTUVWXYZ[\\]\n"
        : "\n00000000: 5051 5253 5455 5657 5859 5a5b 5c5d 5e5f  PQRSTUVWXYZ[\\]^_\n00000010: 6061 6263 6465 6667 6869 6a6b            `abcdefghijk\n");
    });
  }
}

it("exposes CAF packet payloads through the synchronous API", async () => {
  const bytes = caf(1, true);
  const result = await probe(bytes, "/in.caf", true);
  const output = evalSyncFfprobe(undefined, ["-f", "caf", "-show_data", "-show_entries",
    "packet=size,pos,data", "-of", "json", "/in.caf"], () => bytes);
  expect(output).toBeDefined();
  expect(JSON.parse(output!)).toEqual(JSON.parse(result.stdout));
});

for (const [limit, value] of [["maxInputBytes", 100], ["maxMemoryBytes", 64],
  ["maxOutputBytes", 64], ["maxSamplesPerTrack", 1]] as const) {
  it(`enforces ${limit} while dumping CAF packets`, async () => {
    const result = await probe(caf(1, false), "pipe:0", true, { [limit]: value });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(limit);
  });
}
