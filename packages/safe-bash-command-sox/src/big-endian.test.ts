import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav, type WavOptions } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { processAudio } from "./process.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => vi.clearAllMocks());

const pcm = { sampleRate: 8, channels: [Float64Array.of(0.25, 0.5, -0.25, -0.5)] };

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", encodeWav(pcm, { bitsPerSample: 16 }));
  vi.mocked(encodeWav).mockClear();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = {
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, context, stdout, stderr };
}

// SoX 14.4.2 sox.c:2483-2490 and wav.c:1486-1505: -B selects RIFX.
it("writes the PCM16 fixture as big-endian RIFX in the virtual workspace", async () => {
  const { fs, context, stdout, stderr } = await fixture();
  expect(await createSoxCommand({ limits: { maxOutputBytes: 52 } }).execute({ ...context, args: ["in.wav", "-B", "out.wav"] }))
    .toEqual({ exitCode: 0 });
  const bytes = await readFuseFile(fs, "/out.wav");
  expect(bytes).toEqual(Uint8Array.from([
    82, 73, 70, 88, 0, 0, 0, 44, 87, 65, 86, 69,
    102, 109, 116, 32, 0, 0, 0, 16, 0, 1, 0, 1,
    0, 0, 0, 8, 0, 0, 0, 16, 0, 2, 0, 16,
    100, 97, 116, 97, 0, 0, 0, 8, 32, 0, 64, 0, 224, 0, 192, 0
  ]));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect([44, 46, 48, 50].map(offset => view.getUint16(offset)))
    .toEqual([0x2000, 0x4000, 0xe000, 0xc000]);
  expect([44, 46, 48, 50].map(offset => view.getInt16(offset) / 32768))
    .toEqual(Array.from(pcm.channels[0]!));
  expect(await createSoxCommand().execute({ ...context, args: ["out.wav", "roundtrip.wav"] }))
    .toEqual({ exitCode: 0 });
  expect(decodePcm(await readFuseFile(fs, "/roundtrip.wav"))).toEqual(pcm);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
});

it("keeps ordinary copy, explicit little endian, and help working", async () => {
  const { fs, context, stdout, stderr } = await fixture();
  const command = createSoxCommand();
  for (const options of [[], ["-L"], ["-B", "-L"]]) {
    expect(await command.execute({ ...context, args: ["in.wav", ...options, "copy.wav"] }))
      .toEqual({ exitCode: 0 });
    expect(decodePcm(await readFuseFile(fs, "/copy.wav"))).toEqual(pcm);
    expect(await readFuseFile(fs, "/copy.wav")).toEqual(await readFuseFile(fs, "/in.wav"));
  }
  expect(await command.execute({ ...context, args: ["--help"] })).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout).toString()).toContain("-L|-B");
  expect(stderr).toEqual([]);
});

it("rejects oversized RIFX before encoding or replacing the destination", async () => {
  const { fs, context, stderr } = await fixture();
  const sentinel = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", sentinel);
  expect(await createSoxCommand({ limits: { maxOutputBytes: 51 } }).execute({
    ...context, args: ["in.wav", "-B", "out.wav"]
  })).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr).toString()).toContain("Output byte limit exceeded");
  expect(encodeWav).not.toHaveBeenCalled();
  expect(await readFuseFile(fs, "/out.wav")).toEqual(sentinel);
});

it("admits the endian conversion work before encoding", () => {
  const input = encodeWav(pcm);
  const limits = { maxSamples: 10, maxWorkSamples: 60 };
  expect(processAudio([input], [], {}, limits).outputs[0]).toEqual(input);
  vi.mocked(encodeWav).mockClear();
  expect(() => processAudio([input], [], { endian: "be" }, limits))
    .toThrow("Audio work limit exceeded");
  expect(encodeWav).not.toHaveBeenCalled();
});

it.each<WavOptions>([
  { bitsPerSample: 8 }, { bitsPerSample: 24 }, { bitsPerSample: 32 },
  { bitsPerSample: 32, float: true }, { bitsPerSample: 64, float: true }
])("preserves sample bytes, padding, fact, and INFO in RIFX %j", format => {
  const input = encodeWav({ sampleRate: 8, channels: [Float64Array.of(-0.5)] }, {
    ...format, tags: { title: "é🎵" }
  });
  const little = processAudio([input], [], {}, { maxSamples: 10 }).outputs[0]!;
  const big = processAudio([input], [], { endian: "be" }, {
    maxSamples: 10, maxOutputBytes: little.length
  }).outputs[0]!;
  expect(big).toHaveLength(little.length);
  expect(new TextDecoder().decode(big.subarray(0, 4))).toBe("RIFX");
  const be = new DataView(big.buffer, big.byteOffset, big.byteLength);
  const le = new DataView(little.buffer, little.byteOffset, little.byteLength);
  expect(be.getUint32(4)).toBe(le.getUint32(4, true));
  for (let offset = 12; offset < little.length;) {
    const size = le.getUint32(offset + 4, true);
    expect(be.getUint32(offset + 4)).toBe(size);
    const id = new TextDecoder().decode(little.subarray(offset, offset + 4));
    const start = offset + 8;
    if (id === "data") {
      const width = format.bitsPerSample! / 8;
      expect(big.subarray(start, start + width)).toEqual(little.slice(start, start + width).reverse());
      if (size % 2) expect(big[start + size]).toBe(0);
    } else if (id === "fact") expect(be.getUint32(start)).toBe(1);
    else if (id === "LIST") {
      expect(new TextDecoder().decode(big.subarray(start, start + 8))).toBe("INFOINAM");
      expect(be.getUint32(start + 8)).toBe(le.getUint32(start + 8, true));
      expect(big.subarray(start + 12, start + size)).toEqual(little.subarray(start + 12, start + size));
    }
    offset = start + size + size % 2;
  }
});
