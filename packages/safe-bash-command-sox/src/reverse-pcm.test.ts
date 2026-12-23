import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { processAudio } from "./process.js";
import fixtures from "./reverse-pcm-reference.json" with { type: "json" };

function dataChunk(bytes: Uint8Array): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = Buffer.from(bytes.subarray(0, 4)).toString() === "RIFF";
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = view.getUint32(offset + 4, little);
    if (Buffer.from(bytes.subarray(offset, offset + 4)).toString() === "data")
      return Buffer.from(bytes.subarray(offset + 8, offset + 8 + size)).toString("hex");
    offset += 8 + size + size % 2;
  }
  throw new Error("Missing WAV data chunk");
}

// Recorded SoX 14.4.2 data chunks; reference tools are never run by these tests.
const reversals = [[], ["-X"], ["-N"], ["-X", "-N"], ["-N", "-X"]];
const cases = fixtures.flatMap(fixture => reversals.flatMap(flags =>
  [[], ["-L"], ["-B"], ["-x"]].flatMap(endian =>
    (flags.length && endian.length ? [[...endian, ...flags], [...flags, ...endian]] : [[...endian, ...flags]])
      .map(options => ({ ...fixture, options, flags, bigEndian: endian[0] === "-B" || endian[0] === "-x" }))
  )));

it.each(cases)("matches recorded PCM$bits WAV bytes with $options", async ({ input, bits, little, big, options, flags, bigEndian }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", Buffer.from(input, "hex"));
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const context: CommandContext = {
    command: "sox", args: ["in.wav", "-b", String(bits), ...options, "out.wav"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} }, stderr: { write: stderr }
  };
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  const expected = bits !== 8 || !flags.length ? (bigEndian ? big : little)
    : flags.length === 2 ? "84cea318563df0"
      : flags[0] === "-X" ? "48ec3a8165d30f" : "2173c5186abc0f";
  expect(dataChunk(output)).toBe(expected);
  expect(Buffer.from(output.subarray(0, 4)).toString()).toBe(bigEndian ? "RIFX" : "RIFF");
  expect(stderr).not.toHaveBeenCalled();
});

it.each(fixtures.filter(fixture => fixture.bits > 8))("keeps PCM$bits work, output limits, and cancellation with reversal requested", ({ input, bits }) => {
  const bytes = Buffer.from(input, "hex");
  const checkBudget = vi.fn();
  const limits = { maxSamples: 7, maxWorkSamples: bits === 16 ? 29 : bits === 24 ? 131 : 137 };
  const plain = processAudio([bytes], [], {}, limits, [], { checkBudget });
  const checks = checkBudget.mock.calls.length;
  checkBudget.mockClear();
  const output = { reverseBits: true, reverseNibbles: true };
  expect(processAudio([bytes], [], output, limits, [], { checkBudget })).toEqual(plain);
  expect(checkBudget).toHaveBeenCalledTimes(checks);
  expect(() => processAudio([bytes], [], output, { ...limits, maxOutputBytes: plain.outputs[0]!.length - 1 }))
    .toThrow("Output byte limit exceeded");
  const reason = new Error("cancel WAV conversion");
  expect(() => processAudio([bytes], [], output, limits, [], { signal: AbortSignal.abort(reason) })).toThrow(reason);
});

it.each(fixtures.filter(fixture => fixture.bits > 8))("preserves PCM$bits through pipes with -D -N -X", async ({ input, little, bits }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const stdout: Uint8Array[] = [];
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  expect(await createSoxCommand().execute({
    command: "sox", args: ["-D", "-t", "wav", "-", "-b", String(bits), "-N", "-X", "-t", "wav", "-"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () { yield Buffer.from(input, "hex"); })(),
    stdout: { write: async bytes => { stdout.push(bytes.slice()); } }, stderr: { write: stderr }
  })).toEqual({ exitCode: 0 });
  const output = Buffer.concat(stdout);
  expect(dataChunk(output)).toBe(little);
  expect(stderr).not.toHaveBeenCalled();
});
