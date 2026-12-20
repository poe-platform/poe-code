import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const header = Buffer.from("636166660001000064657363000000000000002040bf4000000000006c70636d000000000000000200000001000000010000001064617461000000000000000400000000", "hex");
function caf(samples: number) {
  const bytes = Buffer.alloc(68 + samples * 2);
  header.copy(bytes);
  bytes.writeUInt32BE(2, 32);
  bytes.writeBigInt64BE(BigInt(samples * 2 + 4), 56);
  for (let index = 68; index < bytes.length; index++) bytes[index] = index % 256;
  return bytes;
}

afterEach(() => vi.restoreAllMocks());

async function probe(bytes: Uint8Array, args: string[], limits = {}, abort = false) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.caf", bytes);
  const spans: { offset: number; length: number }[] = [];
  const controller = new AbortController();
  const read = fs.read.bind(fs);
  vi.spyOn(fs, "read").mockImplementation(async (ino, fh, offset, length, options) => {
    const result = await read(ino, fh, offset, Math.min(length, 7), options);
    spans.push({ offset: Number(offset), length: result.length });
    if (abort) controller.abort();
    return result;
  });
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand({ limits }).execute({
      command: "ffprobe", ...createCommandArguments(["-v", "error", "-of", "json", ...args, "/in.caf"]),
      cwd: "/", env: {}, fs, signal: controller.signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stdout, stderr, spans };
  } finally { await fs.destroy(); }
}

for (const explicit of [false, true]) for (const samples of [4096, 8192, 16384]) {
  for (const [selection, stream] of [
    ["sample_rate,channels", { sample_rate: "8000", channels: 1 }],
    ["codec_name,duration_ts", { codec_name: "pcm_s16le", duration_ts: samples }]
  ] as const) it(`skips CAF PCM for ${selection}, ${samples} samples, explicit=${explicit}`, async () => {
    const result = await probe(caf(samples), [...(explicit ? ["-f", "caf"] : []), "-show_entries", `stream=${selection}`]);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout).streams).toEqual([stream]);
    expect(result.spans.every(span => span.offset + span.length <= 68)).toBe(true);
    expect(result.spans.reduce((total, span) => total + span.length, 0)).toBeLessThanOrEqual(explicit ? 64 : 88);
  });
}

it("retains metadata after CAF PCM and preserves EOF duration estimates", async () => {
  const input = caf(4096);
  const info = Buffer.from("696e666f0000000000000010000000017469746c650068656c6c6f00", "hex");
  const bytes = Buffer.concat([input, info]);
  const args = ["-show_streams", "-show_format"];
  const result = await probe(bytes, args);
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(JSON.parse(evalSyncFfprobe(undefined, ["-of", "json", ...args, "/in.caf"], () => bytes)!));
  expect(JSON.parse(result.stdout).format.tags).toEqual({ title: "hello" });
  expect(result.spans.every(span => span.offset + span.length <= 68 || span.offset >= input.length)).toBe(true);
});

it("preserves CAF packet payloads and hashes", async () => {
  const bytes = caf(17);
  const args = ["-show_packets", "-show_data", "-show_data_hash", "sha256"];
  const result = await probe(bytes, args);
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(JSON.parse(evalSyncFfprobe(undefined, ["-of", "json", ...args, "/in.caf"], () => bytes)!));
});

it("admits the full CAF size even when samples are skipped", async () => {
  const bytes = caf(4096);
  const result = await probe(bytes, ["-f", "caf", "-show_streams"], { maxInputBytes: bytes.length - 1 });
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("maxInputBytes");
  expect(result.spans).toEqual([]);
});

it("cancels CAF metadata reads", async () => {
  await expect(probe(caf(4096), ["-f", "caf", "-show_streams"], {}, true)).rejects.toMatchObject({ name: "AbortError" });
});
