import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function run(bytes: Uint8Array, file = "recording", flags: string[] = [], limits?: Partial<SoxLimits>) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  if (file !== "-") await writeFuseFile(fs, "/" + file, bytes);
  let stdout = "", stderr = "";
  const result = await createSoxCommand(limits ? { limits } : {}).execute({
    args: ["--i", ...flags, file], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () { yield bytes; })(),
    stdout: { write: async (data: Uint8Array) => { stdout += new TextDecoder().decode(data); } },
    stderr: { write: async (data: Uint8Array) => { stderr += new TextDecoder().decode(data); } }
  } as unknown as CommandContext);
  if (file !== "-") expect(await readFuseFile(fs, "/" + file)).toEqual(new Uint8Array(bytes));
  return { exitCode: result.exitCode, stdout, stderr };
}

// SoX 14.4.2 src/sox.c display_file_info and each format handler's names.
it.each(["recording", "recording.mp3", "recording.WAV", "recording.wavpcm", "recording.amb", "-"])(
  "reports detected WAV format and exact CDDA sectors for %s", async (file) => {
    const bytes = encodeWav({ sampleRate: 44100, channels: [new Float64Array(588)] });
    const suffix = ["recording.WAV", "recording.wavpcm", "recording.amb"].includes(file) ? "" : " (wav)";
    const fileInfo = file === "-" ? "" : "File Size      : 1.22k\nBit Rate       : 732k\n";
    expect(await run(bytes, file)).toEqual({ exitCode: 0, stderr: "", stdout:
      `\nInput File     : '${file}'${suffix}\nChannels       : 1\nSample Rate    : 44100\nPrecision      : 16-bit\nDuration       : 00:00:00.01 = 588 samples = 1 CDDA sectors\n${fileInfo}Sample Encoding: 16-bit Signed Integer PCM\n\n` });
  }
);
it.each([["aiff", "aif"], ["au", "snd"]])("recognizes the %s format alias %s", async (format, alias) => {
  const bytes = readFileSync(new URL(`./fixtures/info/a.${format}`, import.meta.url));
  expect((await run(bytes, "recording")).stdout).toContain(`Input File     : 'recording' (${format})\n`);
  expect((await run(bytes, `recording.${alias.toUpperCase()}`)).stdout)
    .toContain(`Input File     : 'recording.${alias.toUpperCase()}'\n`);
});
it("renders multiple annotation lines and bounds the complete report", async () => {
  const bytes = readFileSync(new URL("./fixtures/info/a.au", import.meta.url));
  const start = bytes.readUInt32BE(4);
  bytes.fill(0, 24, start);
  bytes.set(new TextEncoder().encode("First\nSecond"), 24);
  const result = await run(bytes, "a.au");
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toContain("Comments       : \nFirst\nSecond\n\n");
  const bounded = await run(bytes, "a.au", [], { maxOutputBytes: new TextEncoder().encode(result.stdout).length - 1 });
  expect(bounded.exitCode).toBe(1);
  expect(bounded.stdout).toBe("");
  expect(bounded.stderr).toContain("Output byte limit exceeded");
});

function extensibleWav(float: boolean, validBits = 32): Uint8Array {
  const wav = encodeWav({ sampleRate: 8000, channels: [new Float64Array(8)] }, { bitsPerSample: 32, float });
  const bytes = new Uint8Array(wav.length + 24);
  bytes.set(wav.subarray(0, 36));
  bytes.set(wav.subarray(36), 60);
  const view = new DataView(bytes.buffer);
  view.setUint32(4, bytes.length - 8, true);
  view.setUint32(16, 40, true);
  view.setUint16(20, 0xfffe, true);
  view.setUint16(36, 22, true);
  view.setUint16(38, validBits, true);
  bytes.set([float ? 3 : 1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113], 44);
  return bytes;
}
it.each([[false, 32], [true, 25]] as const)("reports extensible WAV signal precision (float=%s)", async (float, precision) => {
  const bytes = extensibleWav(float);
  expect(await run(bytes, "a.wav", ["-p"])).toEqual({ exitCode: 0, stderr: "", stdout: `${precision}\n` });
  expect((await run(bytes, "a.wav")).stdout).toContain(`Precision      : ${precision}-bit\n`);
});
// Tagged src/wav.c rejects padded extensible samples instead of reporting storage width as precision.
it("rejects unsupported padded extensible samples", async () => {
  const result = await run(extensibleWav(false, 24), "a.wav");
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("WAVE file fmt with padded samples is not supported yet");
});
