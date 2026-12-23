import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import type { MediaResourceLimits } from "@poe-code/mp4-ast";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "../../mp4-ast/src/fixtures/mkv-packet-hashes.json" with { type: "json" };
import laces from "../../mp4-ast/src/fixtures/mkv-laces.json" with { type: "json" };

const bytes = Buffer.from(fixture.hex, "hex");
const args = ["-v", "error", "-show_entries", "packet=stream_index,size,data_hash", "-of", "json"];

async function probe(extra: string[], limits: MediaResourceLimits = {}, signal = new AbortController().signal, input = bytes, target = "/in.mkv") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.mkv", input);
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand({ limits }).execute({
    command: "ffprobe", ...createCommandArguments([...args, ...extra, target]),
    cwd: "/", env: {}, fs, signal,
    stdin: { async *[Symbol.asyncIterator]() { yield input.subarray(0, 17); yield input.subarray(17); } },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  return { ...result, output, diagnostic };
}

it("matches all eleven independently recorded Matroska packet hashes", async () => {
  const result = await probe(["-show_data_hash", "sha256"]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output)).toEqual({ packets: fixture.packets });
  expect(bytes.toString("hex")).toBe(fixture.hex);
});

it("keeps the plain probe projection unchanged", async () => {
  const result = await probe([]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output)).toEqual({ packets: fixture.packets.map(({ stream_index, size }) => ({ stream_index, size })) });
});

it("hashes packets from chunked stdin", async () => {
  const result = await probe(["-show_data_hash", "sha256"], {}, undefined, bytes, "-");
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output)).toEqual({ packets: fixture.packets });
});

it("keeps payload offsets out of full FFprobe packet output", async () => {
  const result = await probe(["-show_data_hash", "sha256", "-show_entries", "packet"]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  const packets = JSON.parse(result.output).packets;
  expect(packets).toHaveLength(11);
  for (const packet of packets) expect(packet).not.toHaveProperty("dataOffset");
});

it("retains hashes when interval selection replays packet records", async () => {
  const result = await probe(["-show_data_hash", "sha256", "-read_intervals", "%+#3"]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output)).toEqual({ packets: fixture.packets.slice(0, 3) });
});

for (const [selection, index] of [["v:0", 0], ["a:0", 1]] as const) {
  it(`hashes only the selected ${selection} packets`, async () => {
    const result = await probe(["-show_data_hash", "sha256", "-select_streams", selection]);
    expect(result.exitCode, result.diagnostic).toBe(0);
    expect(JSON.parse(result.output)).toEqual({ packets: fixture.packets.filter(packet => packet.stream_index === index) });
  });
}

for (const [limit, value] of Object.entries({ maxInputBytes: 1, maxMemoryBytes: 1, maxOutputBytes: 32 })) {
  it(`enforces ${limit} when hashing Matroska`, async () => {
    const result = await probe(["-show_data_hash", "sha256"], { [limit]: value });
    expect(result.exitCode).not.toBe(0);
    expect(result.diagnostic).toContain(limit);
  });
}

it("enforces the CPU budget when hashing Matroska", async () => {
  let now = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now++);
  try {
    await expect(probe(["-show_data_hash", "sha256"], { maxCpuMs: 0 })).rejects.toThrow("maxCpuMs");
  } finally { vi.restoreAllMocks(); }
});

// Hand-authored EBML blocks, independent of the product muxer. Equal-sized
// frames deliberately share stream, block position, and size but differ in bytes.
for (const lace of laces) {
  it(`hashes each ${lace.name} lace separately`, async () => {
    const input = Buffer.from(lace.hex, "hex");
    const result = await probe(["-show_data_hash", "sha256"], {}, undefined, input);
    expect(result.exitCode, result.diagnostic).toBe(0);
    expect(JSON.parse(result.output)).toEqual({ packets: lace.packets });
    expect(JSON.parse(evalSyncFfprobe(input, [...args, "-show_data_hash", "sha256", "-"])!))
      .toEqual({ packets: lace.packets });
    const replay = await probe(["-show_data_hash", "sha256", "-read_intervals", "%+#3"], {}, undefined, input);
    expect(replay.exitCode, replay.diagnostic).toBe(0);
    expect(JSON.parse(replay.output)).toEqual({ packets: lace.packets });
  });
}

it("preserves cancellation", async () => {
  await expect(probe(["-show_data_hash", "sha256"], {}, AbortSignal.abort(new Error("cancelled")))).rejects.toThrow("cancelled");
});

it("hashes the same packets through synchronous probing", () => {
  const output = evalSyncFfprobe(bytes, [...args, "-show_data_hash", "sha256", "-"]);
  expect(JSON.parse(output!)).toEqual({ packets: fixture.packets });
});
