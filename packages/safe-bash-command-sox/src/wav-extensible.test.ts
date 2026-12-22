import { createHash } from "node:crypto";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { processAudio } from "./process.js";
import { AudioMemory } from "./memory.js";
import reference from "./wav-extensible-reference.json" with { type: "json" };

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => vi.clearAllMocks());

it.each(reference.cases)("matches recorded SoX headers and PCM: $channels channels, $bits bits, $effects", async test => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const files = reference.files as Record<string, string>;
  for (const name of test.inputs) await writeFuseFile(fs, `/${name}`, Buffer.from(files[name]!, "hex"));
  const stderr: Uint8Array[] = [];
  const context = {
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    args: ["-D", ...test.inputs, "-b", String(test.bits), "out.wav", ...test.effects],
    stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stderr).toString()).toBe("");
  const output = await readFuseFile(fs, "/out.wav");
  expect(Buffer.from(output.subarray(0, test.header.length / 2)).toString("hex")).toBe(test.header);
  const ast = parseAudio(output);
  const data = ast.nodes.find(node => node.type === "data")!.data;
  expect(createHash("sha256").update(data).digest("hex")).toBe(test.pcmSha256);
});

it.each([1, 2])("retains classic 8/16-bit PCM for %i channels", channels => {
  for (const bitsPerSample of [8, 16] as const) {
    const input = encodeWav({ sampleRate: 8000, channels: Array.from({ length: channels }, () => Float64Array.of(.25)) }, { bitsPerSample });
    expect(processAudio([input], [], {}, { maxSamples: 10 }).outputs[0]).toEqual(input);
  }
});

it("rejects the larger header before encoding, charging work and shared memory", () => {
  const input = Buffer.from(reference.files["4-audio370a.wav"], "hex");
  vi.mocked(encodeWav).mockClear();
  expect(() => processAudio([input], [], {}, { maxSamples: 1000, maxOutputBytes: 615 }))
    .toThrow("Output byte limit exceeded");
  expect(encodeWav).not.toHaveBeenCalled();
  expect(() => processAudio([input], [], {}, { maxSamples: 1000, maxWorkSamples: 1000 }))
    .toThrow("Audio work limit exceeded");
  expect(encodeWav).not.toHaveBeenCalled();
  const reserve = vi.fn((bytes: number) => {
    if (bytes === 616 * 3) throw new Error("header memory denied");
    return () => {};
  });
  expect(() => processAudio([input], [], {}, { maxSamples: 1000 }, [], { memory: new AudioMemory({ reserve }) }))
    .toThrow("header memory denied");
  expect(encodeWav).not.toHaveBeenCalled();
  expect(processAudio([input], [], {}, { maxSamples: 1000, maxOutputBytes: 616 }).outputs[0]).toHaveLength(616);
});

it("uses the final channel count for headers and output admission", () => {
  const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(.25)] });
  for (const [channels, mask] of [[3, 0], [4, 0x33], [6, 0x3f], [8, 0x63f]] as const) {
    const size = 80 + channels * 2;
    const output = processAudio([input], ["channels", String(channels)], {}, { maxSamples: 10, maxOutputBytes: size }).outputs[0]!;
    expect(output).toHaveLength(size);
    expect(parseAudio(output).streams[0]!.channelMask).toBe(mask);
    expect(() => processAudio([input], ["channels", String(channels)], {}, { maxSamples: 10, maxOutputBytes: size - 1 }))
      .toThrow("Output byte limit exceeded");
  }
  const quad = Buffer.from(reference.files["4-audio370a.wav"], "hex");
  const stereo = processAudio([quad], ["channels", "2"], {}, { maxSamples: 1000, maxOutputBytes: 312 }).outputs[0]!;
  expect(parseAudio(stereo).nodes.map(node => node.type)).toEqual(["fmt ", "data"]);
});

it("preserves INFO and odd PCM padding when reversing sample nibbles", () => {
  const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(.25)] }, { bitsPerSample: 24, tags: { title: "é🎵" } });
  const plain = processAudio([input], [], {}, { maxSamples: 10 }).outputs[0]!;
  const reversed = processAudio([input], [], { reverseNibbles: true }, { maxSamples: 10, maxOutputBytes: plain.length }).outputs[0]!;
  const ast = parseAudio(reversed);
  expect(ast.tags).toEqual({ title: "é🎵" });
  expect(ast.nodes.find(node => node.type === "fact")!.fields).toEqual({ samples: 1 });
  expect(ast.nodes.find(node => node.type === "data")!.data).toEqual(Uint8Array.of(0, 0, 2));
  expect(reversed.at(-1)).toBe(0);
  expect(reversed.subarray(0, -4)).toEqual(plain.subarray(0, -4));
});

it("writes extensible RIFX fields in big endian, retaining the GUID tail", () => {
  const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(.25)] }, { bitsPerSample: 24 });
  const output = processAudio([input], [], { endian: "be" }, { maxSamples: 10 }).outputs[0]!;
  expect(Buffer.from(output).toString("hex")).toBe(
    "524946580000004c57415645666d742000000028fffe000100001f4000005dc000030018" +
    "00160018000000040001000000001000800000aa00389b71666163740000000400000001" +
    "646174610000000320000000"
  );
});

it("keeps the shared encoder and floating-point output unchanged", () => {
  const pcm = { sampleRate: 8000, channels: Array.from({ length: 4 }, () => Float64Array.of(.25)) };
  const classic = parseAudio(encodeWav(pcm, { bitsPerSample: 24 }));
  expect(classic.nodes.map(node => node.type)).toEqual(["fmt ", "data"]);
  expect(classic.nodes[0]!.fields!.format).toBe(1);
  const floating = encodeWav(pcm, { bitsPerSample: 32, float: true });
  expect(processAudio([floating], [], {}, { maxSamples: 10 }).outputs[0]).toEqual(floating);
});
