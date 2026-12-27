import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { encodeWav } from "@poe-code/audio-ast";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function run(bytes: Uint8Array, flags: string[] = [], limits?: Partial<SoxLimits>) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/a.wav", bytes);
  let stdout = "", stderr = "";
  const result = await createSoxCommand(limits ? { limits } : {}).execute({
    args: ["--i", ...flags, "a.wav"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (data: Uint8Array) => { stdout += new TextDecoder().decode(data); } },
    stderr: { write: async (data: Uint8Array) => { stderr += new TextDecoder().decode(data); } }
  } as unknown as CommandContext);
  expect(await readFuseFile(fs, "/a.wav")).toEqual(bytes);
  return { exitCode: result.exitCode, stdout, stderr };
}
// Expected encoding descriptions and precision: SoX 14.4.2 formats.c.
it.each([[6, "A-law", 13], [7, "u-law", 14]] as const)("reports companded WAV encoding %i", async (format, encoding, precision) => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(800)] }, { bitsPerSample: 8 });
  new DataView(bytes.buffer).setUint16(20, format, true);
  expect(await run(bytes)).toEqual({ exitCode: 0, stderr: "", stdout:
    `\nInput File     : 'a.wav'\nChannels       : 1\nSample Rate    : 8000\nPrecision      : ${precision}-bit\nDuration       : 00:00:00.10 = 800 samples ~ 7.5 CDDA sectors\nFile Size      : 844\nBit Rate       : 67.5k\nSample Encoding: 8-bit ${encoding}\n\n` });
  const bounded = await run(bytes, [], { maxInputBytes: bytes.length - 1 });
  expect(bounded.exitCode).toBe(1);
  expect(bounded.stdout).toBe("");
});
it("reports ADPCM encoding and decoded precision without decoding samples", async () => {
  const bytes = Uint8Array.from(Buffer.from("UklGRjgAAABXQVZFZm10IBQAAAARAAEAQB8AAHgbAAAIAAQAAgAJAGRhdGEQAAAAAAAAAAAAAAAAAAAAAAAAAA==", "base64"));
  expect(await run(bytes, ["-e"])).toEqual({ exitCode: 0, stderr: "", stdout: "IMA ADPCM\n" });
  expect((await run(bytes)).stdout).toContain("Precision      : 13-bit\n");
  expect((await run(bytes, ["-s"])).stdout).toBe("18\n");
});
it("inspects VOC as unsigned PCM with unknown duration and no sample allocation", async () => {
  const bytes = new Uint8Array([...new TextEncoder().encode("Creative Voice File\x1a"), 26, 0, 20, 1, 31, 17, 1, 4, 0, 0, 131, 0, 128, 128, 0]);
  expect(await run(bytes, ["-e"], { maxSamples: 1 })).toEqual({ exitCode: 0, stderr: "", stdout: "Unsigned Integer PCM\n" });
  expect((await run(bytes)).stdout).toBe("\nInput File     : 'a.wav' (voc)\nChannels       : 1\nSample Rate    : 8000\nPrecision      : 8-bit\nSample Encoding: 8-bit Unsigned Integer PCM\n\n");
  const truncated = await run(bytes.subarray(0, bytes.length - 2));
  expect(truncated.exitCode).toBe(1);
  expect(truncated.stdout).toBe("");
});

// Native SoX 14.4.2: 100 mono PCM16 frames at 8000 Hz. Its type-9 block
// declares eight fewer bytes than it writes; inspection still reports unknown length.
it.each([false, true])("inspects native PCM16 VOC with corrected block size: %s", async (corrected) => {
  const bytes = Buffer.from("Q3JlYXRpdmUgVm9pY2UgRmlsZRoaAAoBKREJzAAAQB8AABABBAAAAAAAAADMB4UPFhdsHnQlHCxUMgs4Mj29QaBF0EhHS/xM7U0XTnlNFEzuSQlHcEMpP0I6xTTBLkYoYyErGrASBgs/A3H7rvMK7Jnkbt2c1jPQRcrgxBPA6bttuKi1orNfsuKxLbI/sxa1rLf7uvu+ocPiyK/O+9S028viLOrF8YP5UAEaCc4QVhigH5omMC1TM/M4AT5wQjZGR0meSzNNAk4KTktNxUt+SXtGw0JhPl85yzOyLSQnMiDtGGkRuQnvASH6YvLF6l/jQtwA", "base64");
  if (corrected) bytes.writeUIntLE(212, 27, 3);
  for (const [flag, stdout] of [["-r", "8000\n"], ["-c", "1\n"], ["-s", "0\n"], ["-e", "Signed Integer PCM\n"]] as const) {
    expect(await run(new Uint8Array(bytes), [flag], { maxSamples: 1 })).toEqual({ exitCode: 0, stdout, stderr: "" });
  }
  const truncated = await run(new Uint8Array(bytes.subarray(0, 41)), ["-r"]);
  expect(truncated.exitCode).toBe(1);
  expect(truncated.stdout).toBe("");
  expect(truncated.stderr).toContain("Truncated");
});
