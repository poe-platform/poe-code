import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe, type MediaCommandsOptions } from "./media.js";

function au(frames = 8, annotation = "") {
  const tags = Buffer.from(annotation);
  const bytes = Buffer.alloc(24 + tags.length + frames * 2);
  [0x2e736e64, 24 + tags.length, frames * 2, 3, 8000, 1]
    .forEach((value, index) => bytes.writeUInt32BE(value, index * 4));
  tags.copy(bytes, 24);
  for (let i = 24 + tags.length; i < bytes.length; i++) bytes[i] = i % 256;
  return bytes;
}

async function probe(bytes: Uint8Array, args: string[] = [], options: MediaCommandsOptions = {}, cancel = false) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.au", bytes);
  const controller = new AbortController();
  const read = fs.read.bind(fs), release = fs.release.bind(fs);
  const spans: [number, number][] = [];
  let input: Parameters<typeof fs.read>[0] | undefined, closes = 0, stdout = "", stderr = "", admitted = 0;
  fs.read = async (...params) => {
    input ??= params[0];
    const chunk = await read(...params);
    if (params[0] === input) {
      spans.push([Number(params[2]), Number(params[2]) + chunk.length]);
      if (cancel) controller.abort(new Error("cancelled AU read"));
    }
    return chunk;
  };
  fs.release = async (...params) => { closes++; await release(...params); };
  const commandArgs = ["-v", "error", "-show_entries", "stream=sample_rate,channels", "-of", "json", ...args, "/input.au"];
  try {
    let error: unknown;
    const result = await Promise.resolve(createFfprobeCommand(options).execute({
      command: "ffprobe", ...createCommandArguments(commandArgs), cwd: "/", env: {}, fs,
      signal: controller.signal, stdin: (async function* () {})(),
      inputBudget: { maxBytes: Number.MAX_SAFE_INTEGER, check(size) { admitted = size; } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    })).catch(reason => { error = reason; });
    return { result, stdout, stderr, error, spans, closes, admitted, commandArgs };
  } finally { await fs.destroy(); }
}

for (const explicit of [false, true]) {
  const format = explicit ? ["-f", "au"] : [];
  it(`skips AU PCM and unselected annotations, explicit=${explicit}`, async () => {
    for (const frames of [8, 64]) for (const annotation of ["", "Title=Evening\n\0"]) {
      const bytes = au(frames, annotation);
      const result = await probe(bytes, format);
      expect(result.result?.exitCode, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout).streams).toEqual([{ sample_rate: "8000", channels: 1 }]);
      expect(result.stdout).toBe(evalSyncFfprobe(undefined, result.commandArgs, () => bytes));
      expect(result.spans.every(([start, end]) => start >= 0 && end <= 24), JSON.stringify(result.spans)).toBe(true);
      expect(result.spans.reduce((total, [start, end]) => total + end - start, 0)).toBe(explicit ? 24 : 36);
      expect(result.admitted).toBe(bytes.length);
      expect(result.closes).toBeGreaterThanOrEqual(1);
    }
  });

  it(`preserves AU annotations, counts, and requested payloads, explicit=${explicit}`, async () => {
    const bytes = au(8, "Title=Evening\n\0");
    for (const extra of [
      ["-show_entries", "format_tags=title"],
      ["-count_packets", "-count_frames", "-show_entries", "stream=nb_read_packets,nb_read_frames"],
      ["-show_packets", "-show_data", "-show_entries", "packet=data,size"],
      ["-show_packets", "-show_data_hash", "sha256", "-show_entries", "packet=data_hash"]
    ]) {
      const result = await probe(bytes, [...format, ...extra]);
      expect(result.result?.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toBe(evalSyncFfprobe(undefined, result.commandArgs, () => bytes));
      expect(result.spans.some(([, end]) => end > 24)).toBe(true);
    }
  });
}

it("admits the complete AU input size before reading its header", async () => {
  const result = await probe(au(), ["-f", "au"], { limits: { maxInputBytes: 24 } });
  expect(result.result?.exitCode).toBe(1);
  expect(result.spans).toEqual([]);
  expect(result.stdout).toBe("");
  expect(result.closes).toBe(1);
});

it("closes AU input on cancellation during the header read", async () => {
  const result = await probe(au(), ["-f", "au"], {}, true);
  expect(result.error).toEqual(new Error("cancelled AU read"));
  expect(result.stdout).toBe("");
  expect(result.closes).toBe(1);
});

it("supports either selected AU header field and unknown payload length", async () => {
  const bytes = au();
  bytes.writeUInt32BE(0xffffffff, 8);
  for (const field of ["sample_rate", "channels"]) {
    const result = await probe(bytes, ["-show_entries", `stream=${field}`]);
    expect(result.result?.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toBe(evalSyncFfprobe(undefined, result.commandArgs, () => bytes));
    expect(result.spans.every(([, end]) => end <= 24)).toBe(true);
  }
});

it("retains the full AU parser for other encodings and stream selectors", async () => {
  for (const encoding of [3, 4, 23]) {
    const bytes = au();
    bytes.writeUInt32BE(encoding, 12);
    const result = await probe(bytes, encoding === 3 ? ["-select_streams", "a:0"] : ["-f", "au"]);
    expect(result.result?.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toBe(evalSyncFfprobe(undefined, result.commandArgs, () => bytes));
    expect(result.spans.some(([, end]) => end > 24)).toBe(true);
  }
});

it("preserves signed AU offsets and rejects invalid header fields", async () => {
  for (const [offset, value] of [[4, 0], [4, 41], [16, 0], [16, 0x80000000], [20, 0], [20, 65536]]) {
    const bytes = au();
    bytes.writeUInt32BE(value!, offset!);
    const result = await probe(bytes, ["-f", "au"]);
    expect(result.result?.exitCode).toBe(1);
    expect(result.stdout).toBe("");
  }
  for (const offset of [1, 0xffffffff]) {
    const bytes = au();
    bytes.writeUInt32BE(offset, 4);
    const result = await probe(bytes);
    expect(result.result?.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toBe(evalSyncFfprobe(undefined, result.commandArgs, () => bytes));
    expect(result.spans.every(([, end]) => end <= 24)).toBe(true);
  }
});

it("preserves AU stream, sample, and duration limits without payload reads", async () => {
  const bytes = au();
  for (const limits of [{ maxStreams: 0 }, { maxSamplesPerTrack: 0 }, { maxDurationSeconds: 0.0001 }]) {
    const result = await probe(bytes, ["-f", "au"], { limits });
    expect(result.result?.exitCode).toBe(1);
    expect(result.stderr).toContain(Object.keys(limits)[0]);
    expect(result.stdout).toBe("");
    expect(result.spans).toEqual([[0, 24]]);
    expect(result.closes).toBe(1);
  }
});
