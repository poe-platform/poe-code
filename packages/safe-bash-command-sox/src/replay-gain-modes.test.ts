import { decodePcm } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { AudioMemory } from "./memory.js";
import { processAudio } from "./process.js";
import reference from "./replay-gain-modes-reference.json" with { type: "json" };

// Recorded SoX 14.4.2 PCM16 output for eight-frame 8 kHz FLAC inputs.
// Only the input FLAC padding blocks have been removed from the recordings.
async function convert(
  inputs: typeof reference,
  options: string[],
  limits: Partial<SoxLimits> = {},
  overrides: Partial<CommandContext> = {}
) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const names = inputs.map((_, index) => `/in${index}.flac`);
  for (const [index, input] of inputs.entries())
    await writeFuseFile(fs, names[index]!, Buffer.from(input.hex, "hex"));
  const sentinel = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", sentinel);
  let stderr = "";
  const context = {
    command: "sox", args: ["-D", ...options, ...names, "-b", "16", "/out.wav"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (data: Uint8Array) => { stderr += new TextDecoder().decode(data); } },
    ...overrides
  } satisfies CommandContext;
  const result = await createSoxCommand({ limits }).execute(context);
  return { ...result, stderr, output: await readFuseFile(fs, "/out.wav"), sentinel };
}

function pcm16(hex: string) {
  const bytes = Buffer.from(hex, "hex");
  return Array.from({ length: bytes.length / 2 }, (_, index) => bytes.readInt16LE(index * 2));
}

for (const options of [[], ["--replay-gain", "off"], ["--replay-gain=off"],
  ["--replay-gain", "track"], ["--replay-gain=track"],
  ["--replay-gain", "album"], ["--replay-gain=album"]]) {
  it.each(reference)(`matches recorded ${options.join(" ") || "omitted"} samples for $name`, async input => {
    const result = await convert([input], options);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    const output = decodePcm(result.output);
    expect(output.sampleRate).toBe(8000);
    const mode = options.join(" ").includes("album") ? "album"
      : options.join(" ").includes("track") ? "track" : "unchanged";
    expect(output.channels.map(channel => Array.from(channel, sample => sample * 32768)))
      .toEqual([pcm16(input[mode])]);
  });
}

for (const mode of ["track", "album"] as const) {
  it(`selects ${mode} gain independently for each input before concatenation`, async () => {
    const inputs = [reference[1]!, reference[2]!, reference[3]!, reference[0]!];
    const result = await convert(inputs, ["--replay-gain", mode]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(Array.from(decodePcm(result.output).channels[0]!, sample => sample * 32768))
      .toEqual(inputs.flatMap(input => pcm16(input[mode])));
  });

  it.each([
    { maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxSamples: 1 }, { maxWorkSamples: 1 }
  ])(`preserves the destination when ${mode} gain exceeds %j`, async limits => {
    const result = await convert([reference[3]!], [`--replay-gain=${mode}`], limits);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("maxInputBytes" in limits ? "file too large" : "limit exceeded");
    expect(result.output).toEqual(result.sentinel);
  });

  it(`retains cancellation while selecting ${mode} gain`, async () => {
    const controller = new AbortController(), reason = new Error(`cancel ${mode} gain`);
    let checks = 0;
    await expect(convert([reference[3]!], [`--replay-gain=${mode}`], {}, {
      signal: controller.signal,
      checkBudget: () => { if (++checks === 5) controller.abort(reason); }
    })).rejects.toBe(reason);
  });
}

it("scales replay gain without reserving another recording", () => {
  const reservations = (["off", "track", "album"] as const).map(replayGain => {
    const bytes: number[] = [];
    const memory = new AudioMemory({ reserve(size) { bytes.push(size); return () => {}; } });
    try {
      processAudio([Buffer.from(reference[3]!.hex, "hex")], [], { bits: 16 },
        { maxSamples: 8 }, [], { memory, replayGain });
    } finally { memory.release(); }
    return bytes;
  });
  expect(reservations[1]).toEqual(reservations[0]);
  expect(reservations[2]).toEqual(reservations[0]);
});
