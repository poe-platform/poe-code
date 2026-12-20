import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

function wav(title: string) {
  const text = Buffer.from(title + "\0");
  const data = 56 + text.length + text.length % 2;
  const bytes = Buffer.alloc(data + 24);
  for (const [offset, value] of [[0, "RIFF"], [8, "WAVEfmt "], [36, "LIST"], [44, "INFOINAM"], [data, "data"]] as const)
    bytes.write(value, offset);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.writeUInt32LE(data - 44, 40);
  bytes.writeUInt32LE(text.length, 52);
  text.copy(bytes, 56);
  bytes.writeUInt32LE(16, data + 4);
  return { bytes, end: 56 + text.length };
}

async function probe(title: string, args: string[], cancel = false, invalid = false) {
  const { bytes, end } = wav(title);
  if (invalid) bytes.writeUInt32LE(bytes.length, 52);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.wav", bytes);
  const controller = new AbortController();
  const read = fs.read.bind(fs);
  let input: Parameters<typeof fs.read>[0] | undefined, payloadBytes = 0, totalBytes = 0, stdout = "", stderr = "";
  fs.read = async (...params) => {
    input ??= params[0];
    if (params[0] === input) {
      const offset = Number(params[2]), length = params[3];
      totalBytes += length;
      payloadBytes += Math.max(0, Math.min(offset + length, end) - Math.max(offset, 56));
      if (cancel && offset === 48) controller.abort(new Error("cancelled INFO header"));
    }
    return read(...params);
  };
  const commandArgs = ["-v", "error", "-of", "json", ...args, "/in.wav"];
  try {
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(commandArgs), cwd: "/", env: {}, fs,
      signal: controller.signal, stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    if (!invalid) expect(stdout).toBe(evalSyncFfprobe(undefined, commandArgs, () => bytes));
    return { ...result, stdout, stderr, payloadBytes, totalBytes };
  } finally { await fs.destroy(); }
}

for (const explicit of [false, true]) {
  for (const entries of ["stream=sample_rate", "format=duration", "format_tags=artist"]) {
    it(`skips unselected WAV INFO values (${entries}, explicit=${explicit})`, async () => {
      let total: number | undefined;
      for (const length of [256, 1024, 4096, 16383, 16384, 32768]) {
        const result = await probe("x".repeat(length), ["-show_entries", entries, ...(explicit ? ["-f", "wav"] : [])]);
        expect(result.exitCode, result.stderr).toBe(0);
        const output = JSON.parse(result.stdout);
        if (entries === "stream=sample_rate") expect(output.streams).toEqual([{ sample_rate: "8000" }]);
        else expect(output.format).toEqual(entries === "format=duration" ? { duration: "0.001000" } : { tags: {} });
        expect(result.payloadBytes).toBe(0);
        total ??= result.totalBytes;
        expect(result.totalBytes).toBe(total);
      }
    });
  }
  it(`preserves selected titles across UTF-8 and 16 KiB boundaries (explicit=${explicit})`, async () => {
    const title = "x".repeat(16383) + "é" + "y".repeat(16383);
    for (const args of [["-show_entries", "format_tags=title"], ["-show_format"]]) {
      const result = await probe(title, [...args, ...(explicit ? ["-f", "wav"] : [])]);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout).format.tags.title).toBe(title);
    }
  });
}

it("checks INFO bounds before skipping an unselected value", async () => {
  const result = await probe("x".repeat(32768), ["-show_entries", "stream=sample_rate"], false, true);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("WAV INFO exceeds LIST bounds");
  expect(result.payloadBytes).toBe(0);
});

it("honors cancellation at a skipped INFO header", async () => {
  await expect(probe("x".repeat(32768), ["-show_entries", "stream=sample_rate"], true))
    .rejects.toThrow("cancelled INFO header");
});
