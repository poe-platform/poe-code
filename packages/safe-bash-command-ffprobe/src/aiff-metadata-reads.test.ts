import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Mono PCM16BE at 8 kHz, with an odd SSND offset and trailing NAME metadata.
function aiff(frames: number) {
  const bytes = Buffer.concat([
    Buffer.from("464f524d0000000041494646434f4d4d000000120001000000000010400bfa0000000000000053534e44000000000000000100000000", "hex"),
    Buffer.alloc(1 + frames * 2 + 1, 0x5a),
    Buffer.from("4e414d45000000055469746c6500", "hex")
  ]);
  bytes.writeUInt32BE(bytes.length - 8, 4);
  bytes.writeUInt32BE(frames, 22);
  bytes.writeUInt32BE(9 + frames * 2, 42);
  return bytes;
}

async function probe(bytes: Buffer, args: string[], options: { maxInputBytes?: number; cancel?: boolean } = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.aiff", bytes);
  const controller = new AbortController();
  const read = fs.read.bind(fs);
  const spans: [number, number][] = [];
  let stdout = "", stderr = "";
  fs.read = async (...params) => {
    const result = await read(...params);
    spans.push([Number(params[2]), result.length]);
    if (options.cancel && params[2] === 38n) controller.abort(new Error("cancelled AIFF metadata"));
    return result;
  };
  const commandArgs = ["-v", "error", "-of", "json", ...args, "/in.aiff"];
  try {
    const result = await createFfprobeCommand({ limits: { maxInputBytes: options.maxInputBytes ?? bytes.length } }).execute({
      command: "ffprobe", ...createCommandArguments(commandArgs), cwd: "/", env: {}, fs,
      signal: controller.signal, stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    if (result.exitCode === 0) expect(stdout).toBe(evalSyncFfprobe(undefined, commandArgs, () => bytes));
    return { ...result, stdout, stderr, spans };
  } finally { await fs.destroy(); }
}

for (const explicit of [false, true]) {
  const format = explicit ? ["-f", "aiff"] : [];
  for (const fields of ["sample_rate", "channels", "sample_rate,channels"]) {
    it(`skips AIFF samples for ${fields}, explicit=${explicit}`, async () => {
      let total: number | undefined;
      for (const frames of [16, 64]) {
        const result = await probe(aiff(frames), [...format, "-show_entries", `stream=${fields}`]);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout)).toMatchObject({ streams: [{
          ...(fields.includes("sample_rate") ? { sample_rate: "8000" } : {}),
          ...(fields.includes("channels") ? { channels: 1 } : {})
        }] });
        for (const [offset, length] of result.spans)
          expect(Math.max(0, Math.min(offset + length, 55 + frames * 2) - Math.max(offset, 55))).toBe(0);
        const readBytes = result.spans.reduce((sum, [, length]) => sum + length, 0);
        total ??= readBytes;
        expect(readBytes).toBe(total);
      }
    });
  }
  it(`reads later COMM fields after padded SSND, explicit=${explicit}`, async () => {
    const original = aiff(16);
    const comm = Buffer.from(original.subarray(12, 38));
    comm.writeUInt16BE(2, 8);
    comm.writeUInt16BE(0x400c, 16);
    const bytes = Buffer.concat([original, comm]);
    bytes.writeUInt32BE(bytes.length - 8, 4);
    const result = await probe(bytes, [...format, "-show_entries", "stream=sample_rate,channels"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).streams).toEqual([{ sample_rate: "16000", channels: 2 }]);
    expect(result.spans.every(([offset, length]) => offset + length <= 55 || offset >= 87)).toBe(true);
  });
  it(`preserves requested metadata after padded SSND, explicit=${explicit}`, async () => {
    const result = await probe(aiff(16), [...format, "-show_entries", "stream=sample_rate,channels:format_tags=title"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ streams: [{ sample_rate: "8000", channels: 1 }], format: { tags: { title: "Title" } } });
  });
  it(`enforces whole-file input limits, explicit=${explicit}`, async () => {
    const bytes = aiff(16);
    const result = await probe(bytes, [...format, "-show_entries", "stream=sample_rate,channels"], { maxInputBytes: bytes.length - 1 });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/maxInputBytes|EFBIG/);
    expect(result.spans).toEqual([]);
  });
  it(`honors cancellation while reading AIFF metadata, explicit=${explicit}`, async () => {
    await expect(probe(aiff(16), [...format, "-show_entries", "stream=sample_rate,channels"], { cancel: true }))
      .rejects.toThrow("cancelled AIFF metadata");
  });
}
