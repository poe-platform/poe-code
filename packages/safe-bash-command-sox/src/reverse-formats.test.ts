import { expect, it, onTestFinished, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { processAudio, type FormatOptions } from "./process.js";

const samples = [0x12, 0x3a, 0x57, 0x69, 0x80, 0xa6, 0xcb, 0xf0];
const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.from(samples, byte => (byte - 128) / 128)] }, { bitsPerSample: 8 });
const reversals = [
  { flags: [], unsigned: "123a576980a6cbf0", signed: "92bad7e900264b70" },
  { flags: ["-X"], unsigned: "485cea960165d30f", signed: "495deb970064d20e" },
  { flags: ["-N"], unsigned: "21a37596086abc0f", signed: "29ab7d9e0062b407" },
  { flags: ["-X", "-N"], unsigned: "84c5ae6910563df0", signed: "94d5be7900462de0" }
];

function payload(bytes: Uint8Array, type: string): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (type === "raw") return bytes;
  if (type === "au" || type === "snd") return bytes.subarray(view.getUint32(4), view.getUint32(4) + view.getUint32(8));
  const wav = type === "wav";
  const little = wav && Buffer.from(bytes.subarray(0, 4)).toString() === "RIFF";
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = view.getUint32(offset + 4, little);
    const name = Buffer.from(bytes.subarray(offset, offset + 4)).toString();
    if (name === "data" && wav) return bytes.subarray(offset + 8, offset + 8 + size);
    if (name === "SSND" && !wav) return bytes.subarray(offset + 16 + view.getUint32(offset + 8), offset + 8 + size);
    offset += 8 + size + size % 2;
  }
  throw new Error("Missing sample payload");
}

// Exact SoX 14.4.2 PCM8 results. Wider samples use an independent numeric model;
// native reference tools never run in tests.
for (const type of ["raw", "au", "aiff", "wav"]) {
  it.each(reversals)(`reverses only ${type} PCM8 samples with $flags`, ({ flags, unsigned, signed }) => {
    for (const count of [7, 8]) {
      const source = encodeWav({ sampleRate: 8000, channels: [Float64Array.from(samples.slice(0, count), byte => (byte - 128) / 128)] },
        { bitsPerSample: 8, tags: { title: "Keep odd metadata" } });
      const options = { type, bits: 8, encoding: type === "raw" || type === "wav" ? "unsigned-integer" : "signed-integer" };
      const plain = processAudio([source], [], options, { maxSamples: 8 }).outputs[0]!;
      const result = processAudio([source], [], { ...options, reverseBits: flags.includes("-X"), reverseNibbles: flags.includes("-N") }, { maxSamples: 8 });
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      const bytes = result.outputs[0]!, data = payload(bytes, type);
      expect(Buffer.from(data).toString("hex")).toBe((type === "raw" || type === "wav" ? unsigned : signed).slice(0, count * 2));
      const start = data.byteOffset - bytes.byteOffset;
      expect(bytes.subarray(0, start)).toEqual(plain.subarray(0, start));
      expect(bytes.subarray(start + count)).toEqual(plain.subarray(start + count));
    }
  });
}

it.each([{ type: "snd", canonical: "au" }, { type: "aif", canonical: "aiff" }, { type: "aifc", canonical: "aiff" }])(
  "accepts reversal for the $type alias", ({ type, canonical }) => {
    const options = { bits: 8, reverseBits: true, reverseNibbles: true };
    expect(payload(processAudio([input], [], { ...options, type }, { maxSamples: 8 }).outputs[0]!, type))
      .toEqual(payload(processAudio([input], [], { ...options, type: canonical }, { maxSamples: 8 }).outputs[0]!, canonical));
  }
);

const wideFormats = ["raw", "au", "aifc", "wav"].flatMap(type =>
  [16, 24, 32, 64].flatMap(bits => (bits === 64 ? [true] : bits === 32 ? [false, true] : [false]).flatMap(floating =>
    (type === "raw" || type === "wav" ? ["le", "be"] as const : ["be"] as const)
      .map(endian => ({ type, bits, floating, endian })))));

it.each(wideFormats)("leaves $type $bits-bit floating=$floating $endian payloads unchanged", ({ type, bits, floating, endian }) => {
  const channels = Array.from({ length: 4 }, (_, channel) => Float64Array.from(samples, byte => (byte - 128 + channel) / 256));
  const source = encodeWav({ sampleRate: 8000, channels }, { bitsPerSample: 32 });
  const options: FormatOptions = { type, bits, endian, encoding: floating ? "floating-point" : "signed-integer" };
  const plain = processAudio([source], [], options, { maxSamples: 32 }).outputs[0]!;
  const expected = Buffer.alloc(32 * bits / 8);
  for (let frame = 0; frame < 8; frame++) for (let channel = 0; channel < 4; channel++) {
    const value = channels[channel]![frame]!, offset = (frame * 4 + channel) * bits / 8;
    if (floating) {
      if (bits === 32 && endian === "le") expected.writeFloatLE(value, offset);
      else if (bits === 32) expected.writeFloatBE(value, offset);
      else if (endian === "le") expected.writeDoubleLE(value, offset);
      else expected.writeDoubleBE(value, offset);
    } else if (endian === "le") expected.writeIntLE(value * 2 ** (bits - 1), offset, bits / 8);
    else expected.writeIntBE(value * 2 ** (bits - 1), offset, bits / 8);
  }
  expect(Buffer.from(payload(plain, type))).toEqual(expected);
  for (const { flags } of reversals.slice(1))
    expect(processAudio([source], [], { ...options, reverseBits: flags.includes("-X"), reverseNibbles: flags.includes("-N") }, { maxSamples: 32 }).outputs[0]).toEqual(plain);
});

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out", Buffer.from("keep"));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const releases: ReturnType<typeof vi.fn>[] = [];
  let live = 0;
  const context: CommandContext = {
    command: "sox", args: [], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () { yield input; })(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    memoryBudget: { reserve(bytes) {
      live += bytes;
      const release = vi.fn(() => { live -= bytes; });
      releases.push(release);
      return release;
    } }
  };
  return { context, stdout, stderr, settled() {
    expect(live).toBe(0);
    expect(releases.length).toBeGreaterThan(0);
    for (const release of releases) expect(release).toHaveBeenCalledTimes(1);
  } };
}

it.each(reversals.slice(1))("supports binary raw pipes with $flags", async ({ flags, unsigned }) => {
  for (const [source, destination] of [["-", "out"], ["in.wav", "-"], ["-", "-"]]) {
    const { context, stdout, stderr, settled } = await fixture();
    expect(await createSoxCommand().execute({ ...context, args: ["-D", "-t", "wav", source!, "-t", "raw", "-e", "unsigned-integer", "-b", "8", "-L", ...flags, destination!] })).toEqual({ exitCode: 0 });
    expect(Buffer.from(destination === "-" ? Buffer.concat(stdout) : await readFuseFile(context.fs, "/out")).toString("hex")).toBe(unsigned);
    expect(stderr).toEqual([]);
    settled();
  }
});

const budgets: { limits: Partial<SoxLimits>; error: string }[] = [
  { limits: { maxInputBytes: 1 }, error: "file too large" },
  { limits: { maxOutputBytes: 1 }, error: "Output byte limit" },
  { limits: { maxSamples: 1 }, error: "sample limit" },
  { limits: { maxWorkSamples: 1 }, error: "work limit" }
];
for (const type of ["raw", "au", "aiff"]) {
  it.each(budgets)(`preserves existing ${type} output and memory on $error`, async ({ limits, error }) => {
    const { context, stderr, settled } = await fixture();
    expect(await createSoxCommand({ limits }).execute({ ...context, args: ["-D", "in.wav", "-t", type, "-b", "8", "-X", "-N", "out"] })).toEqual({ exitCode: 1 });
    expect(Buffer.concat(stderr).toString()).toContain(error);
    expect(Buffer.from(await readFuseFile(context.fs, "/out")).toString()).toBe("keep");
    settled();
  });
  it(`preserves ${type} output when shared memory or cancellation refuses conversion`, async () => {
    for (const mode of ["memory", "cancel"]) {
      const { context, stderr, settled } = await fixture();
      const reserve = context.memoryBudget!.reserve;
      const reason = new Error("owner refused conversion");
      let reservations = 0;
      const controller = new AbortController();
      const command = createSoxCommand().execute({ ...context, signal: controller.signal,
        args: ["-D", "in.wav", "-t", type, "-b", "8", "-X", "-N", "out"],
        memoryBudget: { reserve(bytes) {
          if (++reservations === 5) {
            if (mode === "memory") throw reason;
            controller.abort(reason);
          }
          return reserve(bytes);
        } }
      });
      if (mode === "cancel") await expect(command).rejects.toBe(reason);
      else {
        expect(await command).toEqual({ exitCode: 1 });
        expect(Buffer.concat(stderr).toString()).toContain(reason.message);
      }
      expect(Buffer.from(await readFuseFile(context.fs, "/out")).toString()).toBe("keep");
      settled();
    }
  });
}
