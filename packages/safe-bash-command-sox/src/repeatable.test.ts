import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { aiffAst } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function fixture(limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const samples = Float64Array.of(0.25, 0.5, -0.25, -0.5);
  await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8, channels: [samples] }, { bitsPerSample: 16 }));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = {
    args: ["-R", "in.wav", "out.wav"],
    cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, samples, stdout, stderr, context, command: createSoxCommand({ limits }) };
}

// SoX 14.4.2 sox.c -R: repeatable mode. This PCM copy needs neither random draws nor timestamps.
it("copies PCM16 repeatably in the virtual filesystem", async () => {
  const { fs, samples, stdout, stderr, context, command } = await fixture();
  expect(await command.execute(context)).toEqual({ exitCode: 0 });
  const first = await readFuseFile(fs, "/out.wav");
  expect(parseAudio(first).streams[0]).toMatchObject({
    codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4
  });
  expect(decodePcm(first).channels).toEqual([samples]);
  expect(await command.execute(context)).toEqual({ exitCode: 0 });
  expect(await readFuseFile(fs, "/out.wav")).toEqual(first);
  expect(await command.execute({ ...context, args: ["in.wav", "copy.wav"] })).toEqual({ exitCode: 0 });
  expect(await readFuseFile(fs, "/copy.wav")).toEqual(first);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
  expect(await command.execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("Usage: sox");
});

it.each(["aiff", "wav"].flatMap(format => [false, true].map(repeatable => ({ format, repeatable }))))
("writes $format with repeatable=$repeatable across clock changes", async ({ format, repeatable }) => {
  const { fs, samples, stderr, context, command } = await fixture();
  const clock = vi.spyOn(Date, "now");
  onTestFinished(() => clock.mockRestore());
  const outputs: Buffer[] = [];
  for (const now of [1700000000000, 1700000010000]) {
    clock.mockReturnValue(now);
    expect(await command.execute({ ...context,
      args: ["-D", ...(repeatable ? ["-R"] : []), "in.wav", `out.${format}`]
    })).toEqual({ exitCode: 0 });
    const bytes = Buffer.from(await readFuseFile(fs, `/out.${format}`));
    if (format === "aiff") {
      // SoX 14.4.2 aiff.c uses Unix epoch zero in repeatable mode, in AIFF's 1904 epoch.
      expect(bytes.toString("ascii", 8, 16)).toBe("AIFFCOMT");
      expect(bytes.readUInt32BE(22)).toBe(2082844800 + (repeatable ? 0 : now / 1000));
      expect(bytes.toString("ascii", 30, 46)).toBe("Processed by SoX");
      expect(aiffAst().parse(bytes).tracks[0]!.decodedAudio!.channelData).toEqual([samples]);
      // Ordinary output differs only in these timestamp bytes.
      if (!repeatable) bytes.writeUInt32BE(2082844800, 22);
    } else expect(decodePcm(bytes).channels).toEqual([samples]);
    outputs.push(bytes);
  }
  expect(outputs[1]).toEqual(outputs[0]);
  expect(stderr).toEqual([]);
});

it.each([
  { limits: { maxInputBytes: 1 }, error: "EFBIG" },
  { limits: { maxOutputBytes: 1 }, error: "Output byte limit" },
  { limits: { maxSamples: 1 }, error: "maxSamplesPerTrack" },
  { limits: { maxWorkSamples: 1 }, error: "work limit" }
])("preserves $error with -R", async ({ limits, error }) => {
  const { fs, stderr, context, command } = await fixture(limits);
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  expect(await command.execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain(error);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});

it("preserves cancellation with -R", async () => {
  const { fs, context, command } = await fixture();
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  const reason = new Error("stop repeatable copy");
  await expect(command.execute({ ...context, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  expect(await readFuseFile(fs, "/out.wav")).toEqual(previous);
});
